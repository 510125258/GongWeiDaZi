/** 画布产物后缀的**全识别面遍历**——第 0 期「识别面收敛」的判据（client 侧那一半）。
 *
 *  为什么必须**逐面遍历**、不能逐个函数抽查：这类 bug 的形态就是「某个面自己抄了一份后缀表」，
 *  改后缀时漏掉它，而那一处**不报错**——预览区空白（blob 成了 octet-stream，iframe 不渲染也不报错）、
 *  分享页拿到旧后缀、树上的类型标签印成「网页」、三件套散架各占一行。
 *  2026-09-28 改一次后缀同时踩了「预览空白」与「分享下载拿到旧后缀」，两处都是这条。
 *  抽查只会抽到你想得起来的那些面；把「每个家族的每个后缀」×「每个面」铺开才漏不了。
 *
 *  分三个块：
 *  ① 后缀 × 面的笛卡尔积——每个格子一个断言，红了直接报是**哪个面**漏了哪个后缀；
 *  ② 阴性——不是产物的文件在所有面上都必须纹丝不动（尤其是 `.docx`/`.pptx`：真 Office 文件
 *     绝不能被当成 doc/deck 产物）；
 *  ③ 源码扫描——三处**没法在单测里调到**的面（组件分支、另一个包、那张唯一性）直接读源文件钉住。
 *
 *  面清单里每个都指向一个具体症状，见 `FACE` 的注释。加面时请连症状一起写。
 *
 *  api 侧那一面（`downloadPresentationOf`）在 `apps/api/src/utils/content-type.spec.ts`；
 *  shared 自己那几个面在 `packages/shared/test/artifact-kinds.spec.ts`——三处用同一套铺法。 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ARTIFACT_FAMILIES, ARTIFACT_KINDS, snapshotExtsOf, type ArtifactFamily } from '@gongweidazi/shared'
import { downloadNameOf, isShareableFile, kindOf } from './project-service'
import { mimeFor } from './scheme-fetch'
import { isCodeExt, isTextExt, langFor } from './lang'
import { fallbackVersionHtml } from './version-preview'
import { artifactKindOf } from './report-rows'

const HERE = dirname(fileURLToPath(import.meta.url))
/** 仓库根：本文件在 apps/client/src/lib/ 下 */
const REPO = join(HERE, '..', '..', '..', '..')

/** 一份最小的自包含快照——「原样交给 iframe」那条路要的就是逐字返回 */
const DOC = '<!doctype html><html><body><div id="report">2025年销售分析</div></body></html>'
const DOC_B64 = Buffer.from(DOC, 'utf-8').toString('base64')

interface SweepExt {
  family: ArtifactFamily
  ext: string
  /** 是不是这个族现在**写出来**的那个后缀 */
  current: boolean
  /** 能不能**认出身份**。唯一的 false 是报表存量的 `.html`：与用户自己的网页同形（见 `artifact-kinds`） */
  identity: boolean
  /** 交出去时该还原成什么后缀（`undefined` = 原名原样） */
  presentAs: string | undefined
}

/** 全部后缀，族与代次都标出来 */
const ALL_EXTS: SweepExt[] = ARTIFACT_FAMILIES.flatMap((family) => {
  const k = ARTIFACT_KINDS[family]
  return snapshotExtsOf(family).map((ext) => ({
    family,
    ext,
    current: ext === k.ext,
    identity: k.exts.includes(ext),
    presentAs: k.exts.includes(ext) ? k.presentAs : undefined,
  }))
})

/** 文件名：中文 + 空格 + 多个点，专治「只换最后一段」写成了别的东西 */
const fileOf = (ext: string) => `2025.09.28 销售 分析.${ext}`

interface Face {
  face: string
  observe: (name: string) => unknown
  want: (e: SweepExt) => unknown
}

/** 每一个面 = 「吃文件名 → 一个可比的观测值」。遍历它 × 全部后缀 = 逐格。 */
const FACES: Face[] = [
  {
    face: 'kindOf：树上的类型标签、图标、预览走哪条路',
    observe: kindOf,
    // 认不出身份的那个（存量 .html）落到 html 那一档而不是 report——这是刻意的：用户自己放的
    // 网页与它同类，抢成 report 就会让用户的网页在树上印「报表」
    want: (e) => (e.identity ? e.family : 'html'),
  },
  {
    face: 'isShareableFile：能不能生成分享链接',
    observe: isShareableFile,
    want: () => true,
  },
  {
    face: 'downloadNameOf：交出去时叫什么（保存框 / 打包 zip 的条目名）',
    observe: downloadNameOf,
    want: (e) => (e.presentAs ? fileOf(e.presentAs) : fileOf(e.ext)),
  },
  {
    face: 'mimeFor：预览的 blob 类型，错一个那批文件在预览区恒空白',
    observe: mimeFor,
    want: () => 'text/html',
  },
  {
    face: 'langFor：点「查看源码」时的编辑器高亮',
    observe: langFor,
    want: () => 'html',
  },
  {
    face: 'isCodeExt：能不能走代码编辑器预览',
    observe: isCodeExt,
    want: () => true,
  },
  {
    face: 'isTextExt：能不能退化成纯文本预览',
    observe: isTextExt,
    want: () => true,
  },
  {
    face: 'fallbackVersionHtml：版本历史的兜底（错的症状是版本历史给不出预览）',
    observe: (n) => fallbackVersionHtml(n, DOC_B64),
    want: () => DOC,
  },
  {
    face: 'artifactKindOf：我的作品页认不认它是三件套里的快照那一件',
    // 三族现在都收（第 2 期加了整条 family 轴，见 plan §4.5）。第 0 期这里刻意是
    // `e.family === 'report' ? 'html' : undefined`——那时只把后缀塞进来会让同名的报表与文档
    // 并成一行，所以宁可先不认。家族现在进的是**行的键**，这条限制没有了。
    observe: artifactKindOf,
    want: () => 'html',
  },
]

for (const e of ALL_EXTS) {
  describe(`.${e.ext}（${e.family} 族${e.current ? '，当前写入' : e.identity ? '，存量' : '，存量且认不出身份'}）`, () => {
    it.each(FACES)('$face', ({ observe, want }) => {
      expect(observe(fileOf(e.ext))).toEqual(want(e))
    })
  })
}

describe('阴性：不是画布产物的文件，每个面都纹丝不动', () => {
  const OTHERS = [
    '合同.docx', // 头两个最要紧：真 Office 文件绝不能被认成 doc/deck 产物
    '讲稿.pptx',
    '旧表.doc',
    '旧片.ppt',
    '宏表.xlsm',
    '销售.xlsx',
    '报表.rptwx', // 近似后缀，专防前缀匹配
    'rptw 说明.txt', // 名字里带后缀名，不是后缀
    'Makefile',
  ]

  it('kindOf 落到各自原本的档（不许被抢成 report/doc/deck）', () => {
    expect(kindOf('合同.docx')).toBe('word')
    expect(kindOf('讲稿.pptx')).toBe('ppt')
    // ⚠️ 2026-10-01 起 .doc/.xls/.ppt 归各自那一档（随包 LibreOffice 那轮，见 memory
    // legacy-office-support）——写这份 spec 的时候还是 'other'。
    expect(kindOf('旧表.doc')).toBe('word')
    expect(kindOf('销售.xlsx')).toBe('excel')
    expect(kindOf('报表.rptwx')).toBe('other')
  })

  it('mimeFor 不是 text/html（`.docx`/`.pptx` 走 Office 预览，不是 iframe）', () => {
    for (const n of OTHERS) expect(mimeFor(n), n).not.toBe('text/html')
  })

  it('downloadNameOf 一个字节都不动', () => {
    for (const n of OTHERS) expect(downloadNameOf(n), n).toBe(n)
  })

  it('artifactKindOf 认不出三件套（别把它们收进「我的报表」）', () => {
    for (const n of OTHERS) expect(artifactKindOf(n), n).toBeUndefined()
  })

  it('分享白名单只有 xlsx 放行（`.xlsm` 刻意不在——接收方渲染不了宏表）', () => {
    // ⚠️ 2026-10-09 更正：这条原来写「只有 xlsx 放行」——那是更早一年的口径。
    // 今天放行的是 xlsx / docx / pptx / csv / tsv / html / htm / ick / irt（SHAREABLE_EXTS 那张表），
    // 而 .doc/.ppt（旧二进制）与 .xlsm（宏表）刻意不在其中。判据按那张表写：
    const SHAREABLE = ['.docx', '.pptx', '.xlsx']
    for (const n of OTHERS) expect(isShareableFile(n), n).toBe(SHAREABLE.some((e) => n.endsWith(e)))
  })
})

// ── 源码扫描：单测调不到的那几个面 ────────────────────────────────────────────

/** 递归收源码文件（跳过 node_modules / dist / 隐藏目录） */
function sourcesIn(dir: string, out: string[] = []): string[] {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const ent of entries) {
    const p = join(dir, ent.name)
    if (ent.isDirectory()) {
      if (['node_modules', 'dist', 'target', 'build'].includes(ent.name) || ent.name.startsWith('.')) continue
      sourcesIn(p, out)
    } else if (/\.(ts|tsx|js|mjs)$/.test(ent.name) && !/\.spec\./.test(ent.name)) {
      out.push(p)
    }
  }
  return out
}

function firstPartySources(): string[] {
  const files: string[] = []
  for (const group of ['apps', 'packages']) {
    for (const pkg of readdirSync(join(REPO, group), { withFileTypes: true })) {
      if (!pkg.isDirectory() || pkg.name === 'node_modules') continue
      sourcesIn(join(REPO, group, pkg.name, 'src'), files)
    }
  }
  return files
}

/** 去掉整行注释后的正文（块注释的续行以 `*` 打头，够用——残留的行尾注释会让扫描**误报**，
 *  也就是往「红了要人来看」的方向错，不会静默放过）。 */
function codeOnly(src: string): string {
  return src
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))
    })
    .join('\n')
}

describe('源码扫描：后缀表只能有一份', () => {
  it('引号里的后缀字面量只允许出现在 packages/shared/src/artifact-kinds.ts', () => {
    const files = firstPartySources()
    expect(files.length).toBeGreaterThan(50) // 扫空了就等于没扫——先钉住扫描本身是活的
    // `'rpt'` 也扫：它已经不再被写出来，但仍是**认**的后缀，散到别处同样是下一颗雷
    // ⚠️ 2026-10-09：那四条后缀（.rptw/.rpt/.docw/.pptw）已经**从表里删掉**，
    // 今天唯一写出来的后缀是 irt（i 族的 ick 住在 i-canvas.ts，不归这张表管）。
    const LITS = ["'irt'", '"irt"']
    const TABLE = 'packages/shared/src/artifact-kinds.ts'
    const hits: string[] = []
    for (const lit of LITS) {
      for (const f of files) {
        if (codeOnly(readFileSync(f, 'utf-8')).includes(lit)) hits.push(`${relative(REPO, f).split('\\').join('/')} 含 ${lit}`)
      }
    }
    // 只说「唯一」不够：表被删空、或扫描本身瞎了，也满足「没有别的文件含它」
    expect(hits.filter((h) => !h.startsWith(TABLE))).toEqual([])
    expect(new Set(hits.map((h) => h.split(' 含 ')[1]))).toEqual(new Set(["'irt'"]))
  })

  it('预览分支走的是那两个判据，不是自己抄的正则', () => {
    const src = codeOnly(readFileSync(join(REPO, 'apps/client/src/components/FilePreviewPanel.tsx'), 'utf-8'))
    expect(src).toContain('isHtmlDocKind(kind) || isHtmlDocName(file.name)')
    expect(src).not.toMatch(/rpt|docw|pptw/)
  })

  it('分享页的分流走同一个判据（漏了它，带产物的分享链接点开就报解析失败）', () => {
    const src = codeOnly(readFileSync(join(REPO, 'apps/web/src/pages/SharePreviewPage.tsx'), 'utf-8'))
    expect(src).toContain('isHtmlDocName(m.name)')
    expect(src).not.toMatch(/rpt|docw|pptw/)
  })

  it('api 的下载还原走的是共享实现，不是自己那张表', () => {
    const src = codeOnly(readFileSync(join(REPO, 'apps/api/src/utils/content-type.ts'), 'utf-8'))
    expect(src).toContain('presentationNameOf(name)')
  })
})
