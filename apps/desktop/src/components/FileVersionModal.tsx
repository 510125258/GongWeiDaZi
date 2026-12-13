import { App, Button, Empty, Modal, Tag, Tooltip, Typography } from 'antd'
import { RedoOutlined } from '@ant-design/icons'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  listFileVersions,
  previewFileVersion,
  previewFileVersionBytes,
  restoreFileVersion,
  type FileVersion,
  type ProjectFileItem,
} from '@gongweidazi/local-api'
import { LogoLoading } from './ui/LogoLoading'
import { LazyOoxmlView } from './OoxmlView'
import { fmtBytes, fmtTime, provLabel, sourceMeta } from '../lib/version-display'
import { overlayContainer } from '../lib/overlay-container'

/** 文件版本历史弹窗：预览面板标题栏「版本历史」按钮打开。左侧版本列表、右侧只读预览（office 走 ooxml，其余走兜底 HTML），可回滚。 */
export function FileVersionModal({
  open,
  projectId,
  file,
  onClose,
  onRestored,
}: {
  open: boolean
  projectId: string
  file: ProjectFileItem
  onClose: () => void
  /** 回滚成功回调（调用方刷新当前预览/文件树） */
  onRestored?: () => void
}) {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const [versions, setVersions] = useState<FileVersion[]>([])
  const [loading, setLoading] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  // office 版本走**原始字节**那条路（交给 `@silurus/ooxml`，与主预览同一把尺子）；
  // 其余类型仍走 `previewUrl`（本地兜底 HTML，塞 iframe）
  const [versionBytes, setVersionBytes] = useState<ArrayBuffer | null>(null)
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  /** 回滚二次确认目标（非空 = 弹出确认弹窗） */
  const [restoreTarget, setRestoreTarget] = useState<FileVersion | null>(null)

  const load = useCallback(async () => {
    if (!open) return
    setLoading(true)
    try {
      setVersions(await listFileVersions(projectId, file.id))
    } catch {
      message.error(t('preview.version.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [open, projectId, file.id, message, t])

  useEffect(() => {
    setPreviewUrl(null)
    setCurrentId(null)
    void load()
  }, [open, load])

  // 预览 URL 生命周期：依赖变化先 revoke 旧，卸载 revoke 当前
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const doPreview = async (v: FileVersion) => {
    setPreviewing(true)
    setCurrentId(v.id)
    try {
      const kind = file.kind
      const isOffice = kind === 'excel' || kind === 'csv' || kind === 'tsv' || kind === 'word' || kind === 'ppt'
      setVersionBytes(null)
      if (isOffice) {
        // **office：拿原始字节**，按类型分派（与主预览同一把尺子）
        const { bytes } = await previewFileVersionBytes(projectId, file.id, v.id)
        // office 一视同仁：字节直接给查看器（它自己解析自己画，不经任何宿主、不生成中间 PDF）
        setPreviewUrl(null)
        setVersionBytes(bytes)
        return
      }
      const html = await previewFileVersion(projectId, file.id, v.id)
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return url
      })
    } catch (e) {
      message.error((e as Error).message)
      setCurrentId(null)
    } finally {
      setPreviewing(false)
    }
  }

  const doRestore = (v: FileVersion) => {
    // 二次确认：先弹确认弹窗，确认后才执行回滚
    setRestoreTarget(v)
  }

  const confirmRestore = async () => {
    if (!restoreTarget) return
    setRestoringId(restoreTarget.id)
    try {
      await restoreFileVersion(projectId, file.id, restoreTarget.id)
      message.success(t('preview.version.restoreOk'))
      setPreviewUrl(null)
      setCurrentId(null)
      setRestoreTarget(null)
      onRestored?.()
      await load()
    } catch (e) {
      const err = e as Error
      message.error(err.message === 'FILE_LOCKED' ? t('preview.version.restoreLocked') : err.message)
    } finally {
      setRestoringId(null)
    }
  }

  return (
    <Modal
      title={t('preview.version.modalTitle')}
      open={open}
      onCancel={onClose}
      footer={null}
      width={960}
      centered
      // 全屏预览时挂进全屏元素：默认 portal 到 body，body 不在 top layer 内（见 lib/overlay-container.ts）
      getContainer={overlayContainer}
    >
      {/* **限高**（用户 2026-10-17：「文件版本历史弹窗要限高」；之后又要求「都用百分比限高」）：
          内容区取视口高度的 **72%**——不夹 px 上限，屏幕大的时候跟着长、小的时候跟着缩。
          这个高度必须是**确定值**：左栏的 `overflow:auto` 才有东西可量、才会自己滚；
          右侧预览（OoxmlView / iframe 都是 `flex:1`）也才有高度可铺。 */}
      <div style={{ display: 'flex', gap: 12, height: '72vh' }}>
        {/* 左：版本列表（最新在上）——紧凑布局省宽度，让预览区更大 */}
        <div
          style={{
            width: 210,
            flexShrink: 0,
            borderRight: '1px solid #f0f0f0',
            paddingRight: 8,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
          }}
        >
          <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {loading ? (
              <div style={{ display: 'flex', justifyContent: 'center', marginTop: 32 }}>
                <LogoLoading />
              </div>
            ) : versions.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('preview.version.empty')} style={{ marginTop: 32 }} />
            ) : (
              [...versions].reverse().map((v) => {
                const meta = sourceMeta(v.source)
                return (
                  <div
                    key={v.id}
                    onClick={() => void doPreview(v)}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      background: currentId === v.id ? '#e6f4ff' : '#fafafa',
                      border: `1px solid ${currentId === v.id ? '#91caff' : '#f0f0f0'}`,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Typography.Text
                        style={{ fontSize: 12, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {fmtTime(v.ts)}
                      </Typography.Text>
                      <Tooltip title={t('preview.version.restore')}>
                        <Button
                          size="small"
                          type="text"
                          icon={<RedoOutlined />}
                          loading={restoringId === v.id}
                          onClick={(e) => {
                            e.stopPropagation()
                            doRestore(v)
                          }}
                          style={{ fontSize: 12, color: '#1677ff', flexShrink: 0 }}
                        />
                      </Tooltip>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                      <Tag color={meta.color} style={{ fontSize: 10, margin: 0, lineHeight: '14px', padding: '0 4px' }}>
                        {t(meta.key)}
                      </Tag>
                      <Typography.Text type="secondary" style={{ fontSize: 10 }}>
                        {fmtBytes(v.size)}
                      </Typography.Text>
                    </div>
                    {/* 报表产物才有：这一版是被「数据刷新」还是「AI 修订」换掉的。
                        快照是写盘前拍的，所以措辞是「后被…替换」而不是「由…产出」——
                        详见 lib/version-provenance.ts 的头注释，别把它改反了 */}
                    {v.prov && (
                      <Tooltip title={provLabel(t, v.prov)}>
                        <Typography.Text
                          type="secondary"
                          style={{
                            fontSize: 10,
                            display: 'block',
                            marginTop: 2,
                            maxWidth: '100%',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {provLabel(t, v.prov)}
                        </Typography.Text>
                      </Tooltip>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>
        {/* 右：版本内容只读预览 */}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {previewing ? (
            <LogoLoading variant="fill" />
          ) : versionBytes ? (
            <LazyOoxmlView bytes={versionBytes} name={file.name} onError={(m) => message.error(m)} />
          ) : previewUrl ? (
            <iframe
              title="file-version-preview"
              src={previewUrl}
              sandbox="allow-scripts"
              style={{ flex: 1, border: '1px solid #f0f0f0', borderRadius: 8, background: '#fff', width: '100%' }}
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('preview.version.previewHint')} style={{ margin: 'auto' }} />
          )}
        </div>
      </div>
      {/* 回滚二次确认弹窗（受控，避免嵌套 modal.confirm 层级问题） */}
      <Modal
        title={t('preview.version.restoreConfirm')}
        open={!!restoreTarget}
        onCancel={() => setRestoreTarget(null)}
        onOk={() => void confirmRestore()}
        confirmLoading={restoringId !== null}
        okText={t('preview.version.restore')}
        cancelText={t('ai.common.cancel')}
        okButtonProps={{ danger: true }}
        width={420}
        centered
        getContainer={overlayContainer}
      >
        <Typography.Text type="secondary">{t('preview.version.restoreConfirmDetail')}</Typography.Text>
      </Modal>
    </Modal>
  )
}
