/** 页几何表（第 1 期）的判据。
 *
 *  第 1 期的硬判据是「同一份定义 + 同一份 runtime 生成的 `snapshotHtml` 与改造前逐字节相同」，
 *  那一条由既有的字节基线（`report-export.spec` / `report-parity.spec` 那几百条）兜着。
 *  这里钉的是**它前面那一道**：几何表里的数就是报表今天那套数，一个都不能动。
 *
 *  为什么两道都要有：字节基线只在「生成出来的东西真的变了」时红，而 `report-chart.ts` 里那几个
 *  常量是**转发壳**——`ROW_PX = REPORT_G.rowPx` 这种写法，如果哪天有人把它改回字面量
 *  （`ROW_PX = 48`）而同时把表里的数调了，两边就不声不响地分家了：读常量的人拿到新的、
 *  读表的人拿到旧的，产生的差异还偏偏落在那些字节基线不覆盖的角落里。
 *  下面第二组就是钉「两条来源不许漂」。 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ARTIFACT_FAMILIES, familyOfDoc } from '@gongweidazi/shared'
import { GEOMETRY, PAPERS, PAPERS_OF, REPORT_G, geometryOfDoc, pageRowsOf, paperSizeMm, paperSizePx, rowPitchOf, type PageGeometry, type PaperName } from './artifact-geometry'
import {
  GAP_PX,
  GRID_COLS,
  IMAGE_CONTENT_W,
  IMAGE_PAD,
  IMAGE_SCALE,
  IMAGE_W,
  PAGE_GAP,
  ROW_PX,
  cellHeight,
  cellWidth,
  columnWidthAt,
} from './report-chart'

const HERE = dirname(fileURLToPath(import.meta.url))
/** 仓库根：本文件在 apps/client/src/lib/ 下 */
const REPO = join(HERE, '..', '..', '..', '..')

describe('报表几何 = 今天那套数（改这张表就是改报表版面）', () => {
  it('七个字段逐位钉住', () => {
    expect(REPORT_G).toEqual({
      cols: 12,
      rowPx: 48,
      gapPx: 12,
      contentW: 1180,
      pad: 12,
      scale: 2,
      pageGap: 24,
    })
  })

  it('`REPORT_G` 就是表里那一项（不是另抄的一份）', () => {
    expect(REPORT_G).toBe(GEOMETRY.report)
  })

  it('行距 = 行高 + 间隙（展开就是那条 h×ROW_PX + (h−1)×GAP_PX）', () => {
    expect(rowPitchOf(REPORT_G)).toBe(60)
    expect(cellHeight(1)).toBe(48) // 1 行就是纯行高
    expect(cellHeight(2)).toBe(108) // 2 行 = 48 + 12 + 48
    expect(cellHeight(3)).toBe(168)
  })

  it('列宽的算术基线（差一个像素就是「设计器里摆好了、导出件里压着邻卡」）', () => {
    expect(columnWidthAt(IMAGE_CONTENT_W)).toBe(1048 / 12)
    expect(cellWidth(1)).toBe(1048 / 12)
    expect(cellWidth(4)).toBe(4 * (1048 / 12) + 3 * 12)
    expect(cellWidth(12)).toBe(1180) // 满宽那一格正好是内容宽，一列不多一列不少
  })

  it('PNG 画布宽 = 内容宽 + 两侧留白（由式子推，不手写）', () => {
    expect(IMAGE_W).toBe(IMAGE_CONTENT_W + IMAGE_PAD * 2)
    expect(IMAGE_W).toBe(1204)
  })
})

describe('`report-chart.ts` 那几个常量是转发壳，不是第二份定义', () => {
  it('逐个对着表里的字段（谁把它改回字面量、又动了表，两组断言里必有一组红）', () => {
    expect(GRID_COLS).toBe(REPORT_G.cols)
    expect(ROW_PX).toBe(REPORT_G.rowPx)
    expect(GAP_PX).toBe(REPORT_G.gapPx)
    expect(IMAGE_CONTENT_W).toBe(REPORT_G.contentW)
    expect(IMAGE_PAD).toBe(REPORT_G.pad)
    expect(IMAGE_SCALE).toBe(REPORT_G.scale)
    expect(PAGE_GAP).toBe(REPORT_G.pageGap)
  })
})

describe('产物族的几何（2026-10-09 起只剩报表一族）', () => {
  it('每个家族七个字段齐全、都是一个正经的尺寸', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const g = GEOMETRY[family]
      for (const [k, v] of Object.entries(g)) {
        expect(typeof v, `${family}.${k}`).toBe('number')
        expect(Number.isFinite(v), `${family}.${k}`).toBe(true)
        expect(v, `${family}.${k}`).toBeGreaterThan(0)
      }
      expect(g.cols, `${family}.cols`).toBeGreaterThanOrEqual(1)
      expect(Number.isInteger(g.cols), `${family}.cols`).toBe(true)
    }
  })

  it('满宽那一格恒等于内容宽（代数上对任何一套几何都成立，故三族一起钉）', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const g = GEOMETRY[family]
      expect(cellWidth(g.cols, g.contentW, g), family).toBeCloseTo(g.contentW, 6)
    }
  })

  it('**传进去的几何真的被用了**（否则这一期就只是把常量搬了个家）', () => {
    // ⚠️ 2026-10-09：原来这里借的是「演示那一族」的几何当第二套——那两族已删，
    // 表里只剩报表一套，所以**手搓一套**（这一条测的是参数有没有被用，与哪一族无关）。
    const 另一套 = { cols: 12, rowPx: 34, gapPx: 12, contentW: 682, contentH: 1011, pad: 56, scale: 2, pageGap: 24 }
    expect(另一套.contentW).not.toBe(REPORT_G.contentW)
    // 同一格、同样 12 列，换一套几何换一个数
    expect(cellWidth(12, 另一套.contentW, 另一套)).not.toBe(cellWidth(12))
    expect(columnWidthAt(另一套.contentW, 另一套)).not.toBe(columnWidthAt(REPORT_G.contentW))
    expect(cellHeight(2, rowPitchOf(另一套), 另一套)).toBe(2 * rowPitchOf(另一套) - 另一套.gapPx)
    expect(cellHeight(2, rowPitchOf(另一套), 另一套)).not.toBe(cellHeight(2))
  })

  it('缺省参数 = 报表几何（第 1 期唯一的缺省，见 `REPORT_G` 的注释）', () => {
    expect(cellWidth(5)).toBe(cellWidth(5, REPORT_G.contentW, REPORT_G))
    expect(columnWidthAt(900)).toBe(columnWidthAt(900, REPORT_G))
    expect(cellHeight(2)).toBe(cellHeight(2, rowPitchOf(REPORT_G), REPORT_G))
  })
})

describe('几何表只放尺寸，不放排版细节', () => {
  // 行高的字号折算、页名那一截、页脚上下那两圈、水印的浓淡——都还在 `report-chart.ts` 原地。
  // 把它们并进这张表的症状是「改文档的行距，报表的页脚跟着变」。
  const DECLARED: (keyof PageGeometry)[] = ['cols', 'contentW', 'contentH', 'gapPx', 'pad', 'pageGap', 'rowPx', 'scale']

  it('每族只有这八个键里的一部分，没有顺手多塞的', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const keys = Object.keys(GEOMETRY[family])
      expect(keys.length, family).toBeGreaterThanOrEqual(7)
      expect(keys.length, family).toBeLessThanOrEqual(DECLARED.length)
      for (const k of keys) expect(DECLARED, `${family}.${k}`).toContain(k)
    }
  })

  it('`contentH` 在且只在**定页**那一族里（报表的纸面随内容长，没有这个数）', () => {
    expect(GEOMETRY.report.contentH).toBeUndefined()
    expect(Object.keys(GEOMETRY.report)).not.toContain('contentH')
    // ⚠️ 2026-10-09：原来这里还循环断言「其余每一族都有 contentH」——定页的那两族
    // （文档 / 演示）已删，这一半随之去了。哪天恢复它们，从 8e1028a^ 捞回来。
  })
})

// ── 纸张与版式（§4.3.1，2026-09-29 拍板） ──────────────────────────────────────

describe('纸张登记表：mm → px @96dpi', () => {
  // 逐个对着物理尺寸验算。**阳性对照是 A4**——794×1123 是 210×297mm 在 96dpi 下的公认值，
  // 它对了才说明这条换算式（mm ÷ 25.4 × 96）没写歪，后面那些才有意义。
  const CASES: [Parameters<typeof paperSizePx>[0], 'portrait' | 'landscape', number, number][] = [
    ['A4', 'portrait', 794, 1123],
    ['A4', 'landscape', 1123, 794],
    ['A3', 'portrait', 1123, 1587],
    ['A5', 'portrait', 559, 794],
    ['Letter', 'portrait', 816, 1056],
    ['Legal', 'portrait', 816, 1344],
    ['16:9', 'portrait', 1280, 720],
    ['16:10', 'portrait', 1280, 800],
    ['4:3', 'portrait', 960, 720],
  ]

  it.each(CASES)('%s %s → %i × %i', (name, orientation, w, h) => {
    expect(paperSizePx(name, orientation)).toEqual({ w, h })
  })

  it('横版 = 竖版换个个儿（不在表里存两份，就不会有一份忘了改）', () => {
    for (const name of Object.keys(PAPERS) as PaperName[]) {
      const p = paperSizePx(name, 'portrait')
      const l = paperSizePx(name, 'landscape')
      expect(l, name).toEqual({ w: p.h, h: p.w })
    }
  })

  it('缺省方向是竖版', () => {
    expect(paperSizePx('A4')).toEqual(paperSizePx('A4', 'portrait'))
  })
})

describe('纸张登记表：**mm 那一份**（第 3 期的 DOCX 出口要的）', () => {
  // **不做换算**：给的就是表里那两个数。上面那一组是「纸面画多大（px）」这一面，
  // 这一组是「Word 里这张纸叫什么（mm）」那一面——ISO 纸的 mm 是真相，px 才是折出来的。
  const CASES: [PaperName, 'portrait' | 'landscape', number, number][] = [
    ['A4', 'portrait', 210, 297],
    ['A4', 'landscape', 297, 210],
    ['Letter', 'portrait', 215.9, 279.4],
    ['16:9', 'portrait', 338.6582, 190.5],
  ]

  it.each(CASES)('%s %s → %f × %f', (name, orientation, w, h) => {
    expect(paperSizeMm(name, orientation)).toEqual({ w, h })
  })

  it('**逐字等于表里那两个数**（不是 px 折回来的）——折一次再折回去会带上取整残差', () => {
    for (const name of Object.keys(PAPERS) as PaperName[]) {
      const [w, h] = PAPERS[name]
      expect(paperSizeMm(name), name).toEqual({ w, h })
      expect(paperSizeMm(name, 'landscape'), name).toEqual({ w: h, h: w })
    }
    // 阳性对照：A4 的 px 折回 mm 是 210.05，不是 210——这正是「两边各用各自的真相单位」那条
    // 规矩要挡的东西（Word 里会显示成「自定义纸张 21.01 厘米」）
    expect(Math.round((paperSizePx('A4').w / 96) * 25.4 * 100) / 100).not.toBe(paperSizeMm('A4').w)
  })

  it('缺省方向是竖版', () => {
    expect(paperSizeMm('A4')).toEqual(paperSizeMm('A4', 'portrait'))
  })
})

describe('每族的缺省几何**由纸张推出来**，不是随手挑的数', () => {
  it('开放纸张的族：缺省那行 = 缺省纸张 − 2×缺省页边距', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const open = PAPERS_OF[family]
      if (open.length === 0) continue
      const g = GEOMETRY[family]
      const paper = paperSizePx(open[0], 'portrait')
      expect(g.pad, family).toBeGreaterThan(0)
      expect(g.contentW, `${family}：改缺省纸张或 pad 时这一行要跟着重算`).toBe(paper.w - 2 * g.pad)
      expect(g.contentH, `${family}：改缺省纸张或 pad 时这一行要跟着重算`).toBe(paper.h - 2 * g.pad)
    }
  })

  it('**列表第一项就是缺省**（没有第二张「哪张是缺省」的表，就不会分家）', () => {
    expect(PAPERS_OF.report).toEqual([]) // 报表没有纸张这一层
    // ⚠️ 2026-10-09：这里原来钉着文档（A4 = 682）与演示（16:9 = 1232）两族的缺省纸面，
    // 那两族已删。**报表是空数组 = 没有纸张这一层**，所以这一条现在只钉这一句。
  })

  it('每族开放的都是登记表里真有的名字', () => {
    for (const family of ARTIFACT_FAMILIES) {
      for (const name of PAPERS_OF[family]) {
        expect(Object.keys(PAPERS), `${family}/${name}`).toContain(name)
      }
    }
  })

  it('一页放得下几行：定页那族算得出来，报表那种「随内容长」的没有这个数', () => {
    expect(pageRowsOf(REPORT_G)).toBeUndefined()
    // ⚠️ 2026-10-09：原来还钉着文档 21 行 / 演示 12 行——定页的那两族已删。
    // 报表「随内容长」，本来就没有这个数（上一条就是它）。
  })
})

describe('`PageSetup` 覆盖：报表无视它', () => {
  // ⚠️ 2026-10-09：这一段原来有七条用例（缺省 / 换纸张 / 横版 / 改页边距 / 演示画幅 /
  // 只出一个答案…），全部围着**文档与演示那两族**的纸张转——那两族已删，整段收了。
  // 留下的是唯一一条与报表有关的（它说的是「给了也当没给」）。
  it('**报表无视这个字段**（它没有纸张这一层；给了也当没给，不是静默照做）', () => {
    const base = geometryOfDoc({ kind: 'report' })
    expect(geometryOfDoc({ kind: 'report', page: { paper: 'A4', orientation: 'landscape', margin: 96 } })).toEqual(base)
  })
})

describe('`geometryOfDoc`：一份定义该用哪套几何', () => {
  it('没写 `kind` = 报表（写了 `undefined` 也同一条路）', () => {
    expect(geometryOfDoc({})).toBe(REPORT_G)
    expect(geometryOfDoc({ kind: undefined })).toBe(REPORT_G)
  })

  it('报表拿的就是表里那一项（`toBe`，不是等值的副本）', () => {
    // ⚠️ 2026-10-09：原来这里还并排钉着文档 / 演示两族——那两族已删。
    expect(geometryOfDoc({ kind: 'report' })).toBe(GEOMETRY.report)
  })

  it('doc 缺省（`placementOf` 那一类函数收得到 `undefined`）：按报表算，不抛', () => {
    expect(geometryOfDoc(undefined)).toBe(REPORT_G)
    expect(geometryOfDoc(null)).toBe(REPORT_G)
  })

  it('与 `familyOfDoc` 同一个答案（判别位的读点只有一处，两个函数不许分家）', () => {
    for (const family of ARTIFACT_FAMILIES) {
      const doc = family === 'report' ? {} : { kind: family }
      expect(geometryOfDoc(doc), family).toBe(GEOMETRY[familyOfDoc(doc)])
    }
  })
})

// ── 源码扫描：缺省值只许有一处 ────────────────────────────────────────────────

/** 递归收源码文件（跳过 node_modules / dist / 隐藏目录）。与 `artifact-faces.spec` 同一套铺法。 */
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

/** 去掉整行注释后的正文（块注释的续行以 `*` 打头）。残留的行尾注释会让扫描**误报**，
 *  也就是往「红了要人来看」的方向错，不会静默放过。 */
function codeOnly(src: string): string {
  return src
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))
    })
    .join('\n')
}

describe('源码扫描：「缺省 = 报表」这道写法只许有一处', () => {
  it('`?? \'report\'` 只出现在 packages/shared/src/artifact-kinds.ts', () => {
    const files = firstPartySources()
    expect(files.length).toBeGreaterThan(50) // 扫空了就等于没扫——先钉住扫描本身是活的
    // 扫的是**判别位的回落写法**（`kind ?? 'report'` 这个形状），不是 `'report'` 这个字符串本身：
    // 它作为族名到处都合法（`GEOMETRY.report` 是属性名、`report.report?.name || 'report'` 是
    // iframe 的 title 兜底、语言包里是文案）。散开的回落才是这一期要防的东西——它一旦有一处
    // 写成别的，症状是「同一份文档，设计器里是 A4、导出件却是报表版面」，两处各自都说得通、
    // 没人报错。凡是要问「这份定义属于哪一族」的地方都调 `familyOfDoc`。
    const FALLBACK = /\bkind\s*(\?\?|\|\|)\s*['"]report['"]/
    const TABLE = 'packages/shared/src/artifact-kinds.ts'
    const hits: string[] = []
    for (const f of files) {
      const rel = relative(REPO, f).split('\\').join('/')
      if (rel === TABLE) continue
      for (const line of codeOnly(readFileSync(f, 'utf-8')).split('\n')) {
        if (FALLBACK.test(line)) hits.push(`${rel}: ${line.trim()}`)
      }
    }
    expect(hits).toEqual([])
    // 阳性对照：扫描器认得那个写法——真源里那一行必须在，且正则必须在它身上命中
    expect(readFileSync(join(REPO, TABLE), 'utf-8')).toMatch(FALLBACK)
  })
})
