/**
 * 工具箱的预览：给一个**任意绝对路径**就能看效果——图片 / PDF / Office / HTML / 文本 / Markdown。
 *
 * 与项目页那套 `FilePreviewPanel` **共用同一批查看器**（`OoxmlView` / `ImageViewer` / `PdfPreview` /
 * `HtmlPreview` / `TextViewer` / `MarkdownPreview`），差在**取字节的方式**：那边按 `(projectId, fileId)`
 * 走 HTTP，这边按路径本地读（`readFileB64`，文本那几支走 `readText`，见查看器里的 `externalPath`）。
 *
 * 为什么不直接复用整个 `FilePreviewPanel`：它自带那排动作（用 Excel 打开 / 分享 / 版本 / 伴随窗）
 * 全挂在**项目与账号**上，而工具页这两样都没有；硬塞会把一半按钮变成死键。
 *
 * 已知看不了的：`.doc/.xls/.ppt`（97–2003 二进制，`@silurus/ooxml` 只认 OOXML）与压缩包/未知类型。
 */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Empty, Spin } from 'antd'
import { useTranslation } from 'react-i18next'
import { readFileB64 } from '../../lib/ipc-fs'
import { kindOf } from '../../lib/project-service'
import type { ProjectFileItem } from '@gongweidazi/shared'
import type { PreviewToolHandle, PreviewToolMode, PreviewToolState } from '../../components/PreviewToolbar'
import { ImageViewer } from '../../components/ImageViewer'
import { HtmlPreview } from '../../components/HtmlPreview'
import { OoxmlView } from '../../components/OoxmlView'
import { TextViewer } from '../../components/TextViewer'
import { MarkdownPreview } from '../../components/MarkdownPreview'

/** pdf.js 那包不小（项目页也是懒加载），别让它压在工具箱首屏上 */
const LazyPdfPreview = lazy(() =>
  import('../../components/PdfPreview').then((m) => ({ default: m.PdfPreview })),
)

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', pdf: 'application/pdf', html: 'text/html', htm: 'text/html',
}

function b64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const u8 = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) u8[i] = bin.charCodeAt(i)
  return u8.buffer
}

/** 预览工具条认的 `mode`——**与目录树那边同一份判法**（`FilePreviewPanel` 的 `toolMode`），
 *  别自己另编一套：word/ppt 走 pdf 那组控件、表格走 office、图片与 markdown 一组、
 *  文本/JSON 一组，其余（html/zip/未知）没有缩放控件。 */
export function toolModeOf(name: string): PreviewToolMode {
  const kind = kindOf(name)
  const isOffice = kind === 'word' || kind === 'excel' || kind === 'ppt' || kind === 'csv' || kind === 'tsv'
  if (isOffice) return kind === 'word' || kind === 'ppt' ? 'pdf' : 'office'
  if (kind === 'pdf') return 'pdf'
  if (kind === 'image' || kind === 'markdown') return 'image'
  if (kind === 'text' || kind === 'json') return 'text'
  return 'binary'
}

export function ToolPreview({ path, name, handleRef, onToolState }: {
  path: string
  name: string
  /** 预览工具条要的句柄（缩放/适配/翻页都经它调查看器内部方法） */
  handleRef?: React.RefObject<PreviewToolHandle>
  onToolState?: (s: PreviewToolState) => void
}) {
  const { t } = useTranslation()
  const kind = useMemo(() => kindOf(name), [name])
  const ext = (name.split('.').pop() ?? '').toLowerCase()
  /** 97–2003 的老格式：能读到字节，但没有解析器认它 */
  const legacy = ['doc', 'xls', 'ppt'].includes(ext)
  const needsUrl = kind === 'image' || kind === 'pdf' || kind === 'html'
  const isOffice = kind === 'word' || kind === 'excel' || kind === 'ppt' || kind === 'csv' || kind === 'tsv'

  const [buf, setBuf] = useState<ArrayBuffer | null>(null)
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    let made: string | null = null
    setFailed(false)
    setBuf(null)
    setBlobUrl(null)
    if (legacy || kind === 'zip' || kind === 'other') return undefined
    readFileB64(path)
      .then((b64) => {
        if (cancelled) return
        const b = b64ToArrayBuffer(b64)
        if (needsUrl) {
          made = URL.createObjectURL(new Blob([b], { type: MIME[ext] ?? 'application/octet-stream' }))
          setBlobUrl(made)
        } else {
          setBuf(b)
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
      if (made) URL.revokeObjectURL(made)
    }
  }, [path, ext, kind, legacy, needsUrl])

  if (failed) return <Empty description={t('tools.previewFailed', { defaultValue: '这份文件读不出来' })} style={{ marginTop: 48 }} />
  if (legacy) {
    return (
      <Empty
        description={t('tools.previewLegacy', { defaultValue: '老格式（.doc / .xls / .ppt）看不了——先用「转 PDF」那一类工具过一遍' })}
        style={{ marginTop: 48 }}
      />
    )
  }
  if (kind === 'zip' || kind === 'other') {
    return <Empty description={t('tools.previewUnsupported', { defaultValue: '这类文件还不能预览' })} style={{ marginTop: 48 }} />
  }
  if (needsUrl && !blobUrl) return <Spin style={{ marginTop: 48 }} />
  if (isOffice && !buf) return <Spin style={{ marginTop: 48 }} />

  if (kind === 'image' && blobUrl) return <ImageViewer ref={handleRef} blobUrl={blobUrl} name={name} onToolState={onToolState} />
  if (kind === 'pdf' && blobUrl) {
    return (
      <Suspense fallback={<Spin style={{ marginTop: 48 }} />}>
        <LazyPdfPreview ref={handleRef} blobUrl={blobUrl} onToolState={onToolState} />
      </Suspense>
    )
  }
  if (kind === 'html' && blobUrl) return <HtmlPreview ref={handleRef} blobUrl={blobUrl} title={name} onToolState={onToolState} />
  if (isOffice && buf) return <OoxmlView bytes={buf} name={name} handleRef={handleRef} onToolState={onToolState} />
  if (kind === 'markdown') return <MarkdownPreview ref={handleRef} projectId="" file={fakeFile(path, name, kind)} externalPath={path} onToolState={onToolState} />
  // 文本 / JSON / 日志 / 源码：同一支纯文本查看器（工具箱不摆代码编辑器，够看就行）
  return <TextViewer ref={handleRef} projectId="" file={fakeFile(path, name, kind)} externalPath={path} onToolState={onToolState} />
}

/** 文本查看器要一份「项目文件」的形状——工具箱这边按路径读，那个 id 只是占位。 */
function fakeFile(path: string, name: string, kind: string): ProjectFileItem {
  return { id: path, name, kind, size: 0, status: 'ready', path } as unknown as ProjectFileItem
}
