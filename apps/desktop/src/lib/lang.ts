import { HTML_DOC_EXTS } from '@gongweidazi/shared';

/** 扩展名 → 编辑器 languageId（CodeMirror 按语言名/别名匹配）；未知回退 'plaintext' */
const LANG_BY_EXT: Record<string, string> = {
  py: 'python',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  jsx: 'javascript',
  tsx: 'typescript',
  json: 'json',
  jsonc: 'json',
  // 「是一份完整 HTML 文档」的那些后缀（普通网页 + 报表那一族的快照 + i 族画布 `.ick`）
  // 统一按 HTML 高亮——点「查看源码」时看到的就是一份 HTML。名单由后缀表派生（`artifact-kinds`），
  // 别在这儿手抄：漏一个后缀只是不高亮，不报错。
  ...Object.fromEntries(HTML_DOC_EXTS.map((e) => [e, 'html'])),
  xml: 'xml',
  svg: 'xml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  go: 'go',
  java: 'java',
  c: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  h: 'c',
  hpp: 'cpp',
  rs: 'rust',
  sh: 'shell',
  bash: 'shell',
  bat: 'bat',
  ps1: 'powershell',
  sql: 'sql',
  yaml: 'yaml',
  yml: 'yaml',
  ini: 'ini',
  toml: 'ini',
  md: 'markdown',
  php: 'php',
  rb: 'ruby',
}

/** 走代码编辑器预览的扩展名（json 单独处理，md 走专用 Markdown 预览） */
const CODE_EXTS = new Set(
  Object.keys(LANG_BY_EXT).filter((e) => e !== 'json' && e !== 'md'),
)

export function langFor(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return LANG_BY_EXT[ext] ?? 'plaintext'
}

export function isCodeExt(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return CODE_EXTS.has(ext)
}

/** 能当纯文本读出来的扩展名：有语法高亮的全部 + 无高亮的纯文本类。
 *  用途是「哪些格式可以退化成源码预览」——版本历史里 sidecar 渲染不了的格式要有这条路。 */
const TEXT_EXTS = new Set([...Object.keys(LANG_BY_EXT), 'txt', 'log', 'markdown'])

export function isTextExt(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return TEXT_EXTS.has(ext)
}
