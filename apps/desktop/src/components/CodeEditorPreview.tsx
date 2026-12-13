import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { readText } from '../lib/ipc-fs'
import { App } from 'antd'
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { jsonParseLinter } from '@codemirror/lang-json'
import { linter } from '@codemirror/lint'
import type { Extension } from '@codemirror/state'
import { fetchProjectFileContentText, saveProjectFileContent, type ProjectFileItem } from '@gongweidazi/local-api'
import { langFor } from '../lib/lang'
import { useTranslation } from 'react-i18next'
import type { PreviewToolState } from './PreviewToolbar'
import { LogoLoading } from './ui/LogoLoading'

export interface CodeEditorHandle {
  save: () => Promise<void>
  revert: () => void
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  fitPage: () => void
  fitWidth: () => void
}

interface CodeEditorPreviewProps {
  projectId: string
  /** 工具箱那条路：任意绝对路径（不属于任何项目）——给了就按路径本地读，不看 projectId */
  externalPath?: string
  file: ProjectFileItem
  /** 上报 dirty/saving 状态，供父级工具条控制「保存/放弃」按钮 */
  onStateChange?: (s: { dirty: boolean; saving: boolean }) => void
  /** 上报 fit（自适应）状态，供预览标题卡片工具条展示 */
  onToolState?: (s: PreviewToolState) => void
}

/** 后缀 → CodeMirror 语言描述。优先按文件名/后缀匹配 `language-data`；`.irt` / `.ick`
 *  这类自定义后缀回落到 `langFor` 给出的语言名/别名；都不中就是纯文本。 */
function languageOf(name: string): LanguageDescription | null {
  const byFile = LanguageDescription.matchFilename(languages, name)
  if (byFile) return byFile
  const id = langFor(name).toLowerCase()
  if (id === 'plaintext') return null
  return languages.find((l) => l.name.toLowerCase() === id || l.alias.includes(id)) ?? null
}

/** JSON / 代码文件预览：CodeMirror 6，可编辑并保存回磁盘（本地打包，零 CDN）。
 *  自适应宽度 = `EditorView.lineWrapping` 开（长行折行铺满面板）。
 *  语言包由 `@codemirror/language-data` 按文件后缀**懒加载**——没用到的语言不会进 chunk。 */
export const CodeEditorPreview = forwardRef<CodeEditorHandle, CodeEditorPreviewProps>(function CodeEditorPreview(
  { projectId, file, onStateChange, onToolState, externalPath },
  ref,
) {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const [text, setText] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [fit, setFit] = useState<'page' | 'width' | 'none'>('none')
  const [zoom, setZoom] = useState(1)
  const [langExt, setLangExt] = useState<Extension | null>(null)
  const initialRef = useRef<string>('')
  const editorRef = useRef<ReactCodeMirrorRef | null>(null)
  const langId = langFor(file.name)

  const zoomBy = (d: number) => setZoom((z) => Math.min(3, Math.max(0.5, +(z + d).toFixed(2))))

  useEffect(() => {
    let cancelled = false
    setText(null)
    setDirty(false)
    // `externalPath`（工具箱那条路：任意绝对路径、不属于任何项目）走本地读；
    // 项目里的文件仍旧按 (projectId, fileId) 取。两处同一个用法，省得养两份查看器。
    const load = externalPath
      ? readText(externalPath)
      : fetchProjectFileContentText(projectId, file.id)
    load
      .then((t) => {
        if (cancelled) return
        initialRef.current = t
        setText(t)
      })
      .catch(() => {
        if (!cancelled) message.error(t('preview.readFileFailed', { name: file.name }))
      })
    return () => {
      cancelled = true
    }
  }, [projectId, file.id, file.name, externalPath])

  // 语言包按需下载：换文件时先把上一份卸掉，加载失败就按纯文本看（别让高亮挡住文件本身）
  useEffect(() => {
    let cancelled = false
    setLangExt(null)
    const desc = languageOf(file.name)
    if (!desc) return
    desc
      .load()
      .then((support) => {
        if (!cancelled) setLangExt(support)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [file.name])

  useEffect(() => {
    onStateChange?.({ dirty, saving })
  }, [dirty, saving, onStateChange])

  useEffect(() => {
    onToolState?.({ zoomPct: Math.round(zoom * 100), fit })
  }, [zoom, fit, onToolState])

  const fontSize = 13 * zoom
  const theme = useMemo(
    () =>
      EditorView.theme({
        '&': { height: '100%', fontSize: `${fontSize}px` },
        '.cm-scroller': { overflow: 'auto' },
        '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
      }),
    [fontSize],
  )

  const extensions = useMemo(() => {
    const out: Extension[] = [theme]
    if (langExt) out.push(langExt)
    // JSON 保留解析错误提示（与旧编辑器的 JSON 诊断等价）
    if (langId === 'json') out.push(linter(jsonParseLinter()))
    if (fit !== 'none') out.push(EditorView.lineWrapping)
    return out
  }, [theme, langExt, langId, fit])

  const revert = () => {
    setText(initialRef.current)
    setDirty(false)
    const view = editorRef.current?.view
    if (view) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: initialRef.current } })
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      await saveProjectFileContent(projectId, file.id, text ?? '')
      // 通知 ProjectPage 刷新文件树备份角标（乐观置「同步中」+ 稍后拉最终状态）
      window.dispatchEvent(new CustomEvent('gongweidazi:file-saved', { detail: { fileId: file.id } }))
      initialRef.current = text ?? ''
      setDirty(false)
      message.success(t('preview.saved'))
    } catch (e) {
      message.error(t('preview.saveFailed', { message: (e as Error).message }))
    } finally {
      setSaving(false)
    }
  }

  useImperativeHandle(ref, () => ({
    save,
    revert,
    zoomIn: () => zoomBy(0.25),
    zoomOut: () => zoomBy(-0.25),
    resetZoom: () => setZoom(1),
    fitPage: () => setFit('page'),
    fitWidth: () => setFit('width'),
  }))

  if (text === null) {
    return <LogoLoading variant="fill" />
  }

  return (
    <div style={{ flex: 1, minHeight: 0, position: 'relative', background: '#fff' }}>
      <CodeMirror
        ref={editorRef}
        height="100%"
        value={text}
        theme="light"
        extensions={extensions}
        basicSetup={{
          lineNumbers: true,
          foldGutter: false,
          autocompletion: false,
          highlightActiveLine: true,
          tabSize: 2,
        }}
        indentWithTab
        onChange={(v) => {
          setText(v)
          setDirty(v !== initialRef.current)
        }}
        style={{ height: '100%' }}
      />
    </div>
  )
})
