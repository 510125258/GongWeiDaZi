/**
 * 预览下方的**文件信息**：一份文件摊成同一套读数——**不分格式，位置与样式都一样**。
 *
 * 三处来源，合成**一张四列表**（antd `Descriptions` 的 `column={2}` ⇒ 每行两组「名 / 值」，
 * 视觉上就是四列；**行数跟着数据走**，有几项画几行）：
 *  ① **基本项**（名称 / 大小 / 修改时间 / 路径）：本地 `stat` 就有，任何文件都给；
 *  ② **最常用的那点读数**：图片给尺寸/格式，PDF 给页数；
 *  ③ **元数据**：交给引擎那支 `file-metadata`（read）——它已经把 14 种格式的字段**统一成中文名**
 *     （文档属性 / EXIF / PDF 信息 / ID3…），读不出来的格式就只留上面那些。
 *
 * ⚠️ 读同一份文件要便宜：元数据只读文件头，`stat` 是本地调用，都不搬整个文件。
 */
import { useEffect, useState } from 'react'
import { App as AntApp, Button, Descriptions, Tooltip, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { ExportOutlined, FolderOpenOutlined } from '@ant-design/icons'
import { stat } from '../../lib/ipc-fs'
import { openLocalPath, runFileOp } from '../../client-api'
import { dirOf, nameOf } from './catalog'

function humanSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function ToolFileInfo({ path }: { path: string }) {
  const { t, i18n } = useTranslation()
  const { message } = AntApp.useApp()   // 静态 `message` 在这儿不上屏，见 ToolPage 那条注释
  const [size, setSize] = useState<number | null>(null)
  const [mtime, setMtime] = useState<number | null>(null)
  const [meta, setMeta] = useState<[string, string][]>([])
  /** 各格式最常用的那点读数（图片尺寸 / PDF 页数）——只这两支，别长成一棵格式树 */
  const [extra, setExtra] = useState<[string, string][]>([])

  useEffect(() => {
    let cancelled = false
    setSize(null)
    setMtime(null)
    setMeta([])
    setExtra([])
    // ① 基本项：本地 stat，任何文件都有
    stat(path)
      .then(([len, ms]) => {
        if (cancelled) return
        setSize(len)
        setMtime(ms)
      })
      .catch(() => undefined)
    // ② 最常用的那点读数
    const ext = (path.split('.').pop() ?? '').toLowerCase()
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff'].includes(ext)) {
      runFileOp<{ size?: string; format?: string }>('image-info', { path }, dirOf(path))
        .then((r) => {
          if (cancelled) return
          setExtra(([
            ['dimensions', String(r?.size ?? '')],
            ['format', String(r?.format ?? '')],
          ] as [string, string][]).filter(([, v]) => v))
        })
        .catch(() => undefined)
    } else if (ext === 'pdf') {
      runFileOp<{ pages?: number }>('pdf-info', { path }, dirOf(path))
        .then((r) => {
          if (!cancelled && r?.pages != null) setExtra([['pages', String(r.pages)]])
        })
        .catch(() => undefined)
    }
    // ③ 元数据：引擎那支统一读法；读不出来的格式（txt/csv/压缩包…）就只留上面那些
    runFileOp<{ metadata?: Record<string, unknown> }>('file-metadata', { action: 'read', path }, dirOf(path))
      .then((r) => {
        if (cancelled || !r || typeof r !== 'object') return
        const rows: [string, string][] = []
        for (const [k, v] of Object.entries(r.metadata ?? {})) {
          if (v == null || v === '') continue
          rows.push([k, Array.isArray(v) ? v.join('、') : String(v)])
        }
        setMeta(rows)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [path])

  // 一行一组「名 / 值」；`column={3}` 每行三组 ⇒ **六列**。
  // ⚠️ 每格**不许换行**：长值（路径、创建时间、生产工具…）一律省略号，悬停用 antd 提示给全文。
  const items: { key: string; label: string; children: React.ReactNode }[] = []
  const push = (key: string, label: string, value: React.ReactNode) => {
    if (value == null || value === '') return
    const text = String(value)
    items.push({
      key,
      label,
      children: (
        <Tooltip title={text}>
          <span className="tool-info-cell">{text}</span>
        </Tooltip>
      ),
    })
  }
  push('name', t('tools.fileinfo.name', { defaultValue: '名称' }), nameOf(path))
  push('size', t('tools.fileinfo.size', { defaultValue: '大小' }), size != null ? humanSize(size) : '')
  push('modified', t('tools.fileinfo.modified', { defaultValue: '修改时间' }),
    mtime != null ? new Date(mtime).toLocaleString(i18n.language) : '')
  push('path', t('tools.fileinfo.path', { defaultValue: '路径' }), path)
  for (const [k, v] of extra) push(k, t(`tools.fileinfo.${k}`, { defaultValue: k }), v)
  for (const [k, v] of meta) push(k, k, v)

  return (
    // ⚠️ 现在只住在**侧滑面板**里（原来贴在预览下面），所以**一行一个字段**：
    //    antd 的响应式 `column` 看的是**视口**宽、不是容器宽 —— 宽屏上它照样按 lg 给三组
    //    （六列）硬塞进 380px 的面板里，挤成一团。直接钉 `column={1}`。
    //    面板 body 自己会滚，所以这里不再限高、也不要那道分隔线（面板标题栏已经划开了）。
    <div className="tools-info" style={{ flex: '0 0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('tools.fileinfo.title', { defaultValue: '文件信息' })}
        </Typography.Text>
        {/* 两个动作都靠右：打开文件 / 打开它所在的目录（用户口径：删掉「复制路径」，换成这两个） */}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 2 }}>
          <Tooltip title={t('tools.openFile', { defaultValue: '打开文件' })}>
            <Button
              size="small"
              type="text"
              icon={<ExportOutlined />}
              onClick={() => void openLocalPath(path).catch((e) => message.error(String(e)))}
            />
          </Tooltip>
          <Tooltip title={t('tools.openFolder', { defaultValue: '打开文件目录' })}>
            <Button
              size="small"
              type="text"
              icon={<FolderOpenOutlined />}
              onClick={() => void openLocalPath(path, true).catch((e) => message.error(String(e)))}
            />
          </Tooltip>
        </span>
      </div>
      <Descriptions
        size="small"
        bordered
        // **一行一个**（用户口径）——别再跟着视口宽自动分栏了，见上面那段注释
        column={1}
        items={items}
        labelStyle={{ width: 76, fontSize: 12, whiteSpace: 'nowrap' }}
        contentStyle={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
      />
    </div>
  )
}
