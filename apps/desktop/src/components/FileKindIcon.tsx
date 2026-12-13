import {
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FileOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileTextOutlined,
  FileUnknownOutlined,
  FileWordOutlined,
  FileZipOutlined,
  FundOutlined,
  GlobalOutlined,
  LayoutOutlined,
} from '@ant-design/icons'
import type { ReactNode } from 'react'
import type { ProjectFileKind } from '@gongweidazi/local-api'
import { i18n } from '../i18n'

const MAP: Record<ProjectFileKind, { icon: ReactNode; color: string; label: string }> = {
  excel: { icon: <FileExcelOutlined />, color: '#2e9e44', label: 'preview.kind.excel' },
  csv: { icon: <FileTextOutlined />, color: '#1677ff', label: 'preview.kind.csv' },
  tsv: { icon: <FileTextOutlined />, color: '#13c2c2', label: 'preview.kind.tsv' },
  json: { icon: <FileUnknownOutlined />, color: '#faad14', label: 'preview.kind.json' },
  markdown: { icon: <FileMarkdownOutlined />, color: '#0f4c81', label: 'preview.kind.markdown' },
  text: { icon: <FileOutlined />, color: '#86909c', label: 'preview.kind.text' },
  html: { icon: <GlobalOutlined />, color: '#d4380d', label: 'preview.kind.html' },
  // 画布产物（`report`，见 shared 的 `artifact-kinds`）：单列一类，树上那一行印的是「报表」
  // 而不是「网页」——它写出来的后缀（`.irt`）只是内部标记，文件本身是一份自包含 HTML 文档。
  // ⚠️ 2026-10-09 起三族只剩这一族（用户口径：「`'rptw','rpt','docw','pptw'` 这些要直接删除」）：
  //    `doc` / `deck` 两个成员**已从 `ProjectFileKind` 里删掉**，这一格的穷尽表跟着少两项。
  //    库里存量的那批（`.docw`/`.pptw` 文件的 kind 仍是 `'doc'`/`'deck'`）走下面那个 `?? MAP.other`
  //    兜底 —— 树上印「其他」、图标是通用文件图标，这是那次删除的**预期效果**，不是漏配。
  report: { icon: <FundOutlined />, color: '#08979c', label: 'preview.kind.report' },
  // iCook 画布文档（`.ick`，见 shared 的 `i-canvas`）：与上面那一族**不是一回事**
  // ——它是「新建出来、当场画」的画布，没有定义 JSON、不配对。
  ick: { icon: <LayoutOutlined />, color: '#1d39c4', label: 'preview.kind.ick' },
  image: { icon: <FileImageOutlined />, color: '#eb2f96', label: 'preview.kind.image' },
  pdf: { icon: <FilePdfOutlined />, color: '#fa541c', label: 'preview.kind.pdf' },
  zip: { icon: <FileZipOutlined />, color: '#722ed1', label: 'preview.kind.zip' },
  word: { icon: <FileWordOutlined />, color: '#2b579a', label: 'preview.kind.word' },
  ppt: { icon: <FilePptOutlined />, color: '#c43e1c', label: 'preview.kind.ppt' },
  other: { icon: <FileOutlined />, color: '#86909c', label: 'preview.kind.other' },
}

export function FileKindIcon({ kind, size = 18 }: { kind: ProjectFileKind; size?: number }) {
  const m = MAP[kind] ?? MAP.other
  return (
    <span style={{ color: m.color, fontSize: size, display: 'inline-flex', flexShrink: 0 }} aria-label={i18n.t(m.label)}>
      {m.icon}
    </span>
  )
}

export function fileKindLabel(kind: ProjectFileKind): string {
  return i18n.t((MAP[kind] ?? MAP.other).label)
}
