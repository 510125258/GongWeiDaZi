import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PDF_CMAP_DIR, PDF_DOC_OPTIONS, PDF_STD_FONT_DIR } from './pdf-assets'

// 判据是一件事：**预览器报出去的那两个地址，磁盘上真有东西**。
// 缺了它们 pdf.js 不报错、只是把中文 PDF 整页画成空白（2026-09-28 真机上就这么白了两份 PDF），
// 所以这里钉住的不是"代码写了什么"，是"那份数据还在不在"——pdfjs-dist 升级换了布局，这里先红。
const PKG = fileURLToPath(new URL('../../node_modules/pdfjs-dist/', import.meta.url))

describe('pdf.js 的外部数据与预览选项对得上', () => {
  it('两个目录在 pdfjs-dist 里都还在', () => {
    for (const d of [PDF_CMAP_DIR, PDF_STD_FONT_DIR]) expect(existsSync(PKG + d), `${d}/ 不在 pdfjs-dist 里`).toBe(true)
  })

  it('地址前缀就是这两个目录，且尾部带斜杠（pdf.js 是直接拼文件名的）', () => {
    expect(PDF_DOC_OPTIONS.cMapUrl).toBe(`/${PDF_CMAP_DIR}/`)
    expect(PDF_DOC_OPTIONS.standardFontDataUrl).toBe(`/${PDF_STD_FONT_DIR}/`)
  })

  it('GB1 那两张表真在：中文 PDF 十有八九会来取它们', () => {
    for (const f of ['UniGB-UTF16-H.bcmap', 'Adobe-GB1-UCS2.bcmap']) {
      expect(existsSync(`${PKG}${PDF_CMAP_DIR}/${f}`), f).toBe(true)
    }
  })

  it('目录里是打包过的 .bcmap（没有同名解包文件），打包标记必须开着', () => {
    expect(existsSync(`${PKG}${PDF_CMAP_DIR}/UniGB-UTF16-H`), '有解包文件的话这条该重写').toBe(false)
    expect(PDF_DOC_OPTIONS.cMapPacked).toBe(true)
  })
})
