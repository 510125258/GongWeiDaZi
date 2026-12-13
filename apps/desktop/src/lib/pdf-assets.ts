/** pdf.js 要的两份外部数据：CMap 表（把 CID 映射成字形）与标准字体数据。
 *
 *  中文 PDF 的字体大多挂着**预定义 CMap**（UniGB-UTF16-H 之类），pdf.js 拿不到这些表时
 *  既不报错也不画错——整页一个字都不出。所以预览器必须显式把这两个地址交给它。
 *
 *  取值的路径前缀与 `vite.config.ts` 里 pdfjs-data 插件服务/拷贝的目录名是同一对；
 *  那边刻意不 import 这个模块（构建配置 import 应用模块会让改一个 src 文件就重启 dev server）。 */
export const PDF_CMAP_DIR = 'cmaps'

export const PDF_STD_FONT_DIR = 'standard_fonts'

/** 交给 react-pdf `<Document options>` 的那一份。定义在模块级——写在组件里每次渲染都会重开文档。 */
export const PDF_DOC_OPTIONS = {
  cMapUrl: `/${PDF_CMAP_DIR}/`,
  // node_modules/pdfjs-dist/cmaps 里全是打包过的 .bcmap，不带这个标记它会去找不存在的解包文件
  cMapPacked: true,
  standardFontDataUrl: `/${PDF_STD_FONT_DIR}/`,
} as const
