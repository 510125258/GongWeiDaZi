import { Alert, App, Button, Input, Modal, Radio, Space, Tabs, Typography } from 'antd'
import { ExportOutlined, FolderOpenOutlined, ImportOutlined } from '@ant-design/icons'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getDataPath, setDataPath } from '../lib/dataPath'
import { exportAllData, stageRestore } from '../client-api'
import { getVbaSecurityLevel, setVbaSecurityLevel, type VbaSecurityLevel } from '../lib/vbaPolicy'
import { LogoLoading } from './ui/LogoLoading'

/** 系统设置统一入口：内部分 tab（数据保存路径 / VBA 宏安全 / 数据迁移）。 */
export function SystemSettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const [current, setCurrent] = useState('path')
  const [defaultPath, setDefaultPath] = useState('')
  const [value, setValue] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const [vbaLevel, setVbaLevel] = useState<VbaSecurityLevel>(getVbaSecurityLevel())
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [migrateDone, setMigrateDone] = useState('')
  const [migrateError, setMigrateError] = useState('')
  /** 选中的导入 zip 路径（非空 = 弹受控确认弹窗） */
  const [importFile, setImportFile] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setLoading(true)
    setError('')
    setDone(false)
    setVbaLevel(getVbaSecurityLevel())
    getDataPath()
      .then((info) => {
        // 注意：这里**不能** setCurrent——current 现在是页签 key，写路径会让 Tabs 匹配不到任何页
        setDefaultPath(info.default)
        setValue(info.current)
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false))
  }, [open])

  const samePath = (a: string, b: string): boolean =>
    a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()

  const browse = async () => {
    try {
      const dir = await openDialog({ directory: true, title: t('project.settings.browseTitle') })
      if (typeof dir === 'string') {
        setValue(dir)
        setError('')
      }
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const save = async () => {
    const v = value.trim()
    if (!v) {
      setError(t('project.settings.pathRequired'))
      return
    }
    if (samePath(v, current)) {
      setError(t('project.settings.pathSame'))
      return
    }
    setSaving(true)
    setError('')
    try {
      await setDataPath(v)
      setDone(true)
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  /** 导出全部数据到所选目录（GongWeiDaZi-backup.zip） */
  const handleExport = async () => {
    try {
      // 目录选择器：数据导出到所选目录下的 GongWeiDaZi-backup.zip（导入时选这个文件）
      const dir = await openDialog({ directory: true, title: t('project.settings.exportTitle') })
      if (typeof dir !== 'string') return
      setExporting(true)
      setMigrateError('')
      setMigrateDone('')
      await exportAllData(dir)
      setMigrateDone(t('project.settings.exportOk', { path: `${dir.replace(/[\\/]+$/, '')}\\GongWeiDaZi-backup.zip` }))
    } catch (e) {
      setMigrateError((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  /** 导入备份：选 zip 文件 → 弹受控确认弹窗 → 成功/失败都关闭设置弹窗并顶部提示（成功需重启生效） */
  const handleImport = async () => {
    const file = await openDialog({
      filters: [{ name: 'Zip', extensions: ['zip'] }],
      title: t('project.settings.importTitle'),
    })
    if (typeof file !== 'string') return
    setImportFile(file)
  }

  const confirmImport = async () => {
    if (!importFile) return
    setImporting(true)
    setMigrateError('')
    setMigrateDone('')
    let ok = false
    let errMsg = ''
    try {
      await stageRestore(importFile)
      ok = true
    } catch (e) {
      errMsg = (e as Error).message || t('project.settings.importFailed')
    }
    // 第一步：关闭确认弹窗 + 停 loading（React 状态，立即生效）
    setImportFile(null)
    setImporting(false)
    // 第二步：等 React 提交 + antd 关闭动画后，关闭设置弹窗
    setTimeout(() => {
      onClose()
      // 第三步：设置弹窗关闭后再提示
      setTimeout(() => {
        if (ok) message.success(t('project.settings.importOk'))
        else message.error(errMsg)
      }, 150)
    }, 50)
  }

  const pathTab = (
    <div style={{ position: 'relative' }}>
      {loading && <LogoLoading variant="overlay" />}
      <div style={{ marginTop: 8 }}>
        <div style={{ marginBottom: 16 }}>
          <Typography.Text type="secondary" style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
            {t('project.settings.currentPath')}
          </Typography.Text>
          <Space.Compact style={{ display: 'flex' }}>
            <Input
              value={value}
              onChange={(e) => {
                setValue(e.target.value)
                setError('')
              }}
              placeholder={t('project.settings.pathPlaceholder')}
              disabled={saving}
            />
            <Button icon={<FolderOpenOutlined />} onClick={browse} disabled={saving}>
              {t('project.settings.browse')}
            </Button>
          </Space.Compact>
        </div>
        <div style={{ marginBottom: 16 }}>
          <Typography.Text type="secondary" style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
            {t('project.settings.defaultPath')}
          </Typography.Text>
          <Input value={defaultPath || '-'} disabled />
        </div>

        {done ? (
          <Alert
            type="success"
            showIcon
            style={{ marginTop: 12 }}
            message={t('project.settings.migrating')}
          />
        ) : error ? (
          <Alert type="error" showIcon style={{ marginTop: 12 }} message={error} />
        ) : (
          <Typography.Paragraph type="secondary" style={{ marginTop: 12, fontSize: 12, marginBottom: 0 }}>
            {t('project.settings.restartHint')}
          </Typography.Paragraph>
        )}

        <Space style={{ marginTop: 20, width: '100%', justifyContent: 'space-between' }}>
          <Button onClick={() => setValue(defaultPath)} disabled={saving}>
            {t('project.settings.restoreDefault')}
          </Button>
          <Space>
            <Button onClick={onClose} disabled={saving}>
              {t('account.cancel')}
            </Button>
            <Button type="primary" onClick={save} loading={saving} disabled={done}>
              {t('project.settings.saveAndRestart')}
            </Button>
          </Space>
        </Space>
      </div>
    </div>
  )

  const vbaTab = (
    <div style={{ marginTop: 8, textAlign: 'center' }}>
      <Radio.Group
        value={vbaLevel}
        onChange={(e) => {
          const level = e.target.value as VbaSecurityLevel
          setVbaLevel(level)
          setVbaSecurityLevel(level)
        }}
        optionType="button"
        buttonStyle="solid"
      >
        <Radio.Button value="strict">{t('project.settings.vbaStrict')}</Radio.Button>
        <Radio.Button value="relaxed">{t('project.settings.vbaRelaxed')}</Radio.Button>
      </Radio.Group>
      <Typography.Paragraph type="secondary" style={{ marginTop: 12, fontSize: 12, marginBottom: 0, textAlign: 'center' }}>
        {vbaLevel === 'relaxed' ? t('project.settings.vbaRelaxedDesc') : t('project.settings.vbaStrictDesc')}
      </Typography.Paragraph>
    </div>
  )

  const migrateTab = (
    <div style={{ marginTop: 8 }}>
      <Alert type="info" showIcon style={{ marginBottom: 16 }} message={t('project.settings.migrateHint')} />
      <Space style={{ marginBottom: 16, width: '100%', justifyContent: 'center' }}>
        <Button icon={<ExportOutlined />} onClick={handleExport} loading={exporting}>
          {t('project.settings.export')}
        </Button>
        <Button icon={<ImportOutlined />} onClick={handleImport} loading={importing}>
          {t('project.settings.import')}
        </Button>
      </Space>
      {migrateDone ? (
        <Alert type="success" showIcon message={migrateDone} />
      ) : migrateError ? (
        <Alert type="error" showIcon message={migrateError} />
      ) : null}
    </div>
  )

  /** 本弹窗的页签集合：全是本地/数据类设置 */
  const tabList = [
    { key: 'path', label: t('project.settings.tabPath'), children: pathTab },
    { key: 'vba', label: t('project.settings.vbaTitle'), children: vbaTab },
    { key: 'migrate', label: t('project.settings.migrateTitle'), children: migrateTab },
  ]

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('project.settings.title')}
      footer={null}
      closable={!saving}
      maskClosable={!saving}
      width={600}
    >
      <Tabs activeKey={current} onChange={setCurrent} items={tabList} />
      {/* 导入二次确认（受控，嵌套弹窗层级可靠） */}
      <Modal
        title={t('project.settings.importConfirmTitle')}
        open={!!importFile}
        onCancel={() => setImportFile(null)}
        onOk={() => void confirmImport()}
        confirmLoading={importing}
        okText={t('project.settings.import')}
        cancelText={t('account.cancel')}
        okButtonProps={{ danger: true }}
        width={440}
        centered
      >
        <Typography.Text type="secondary">{t('project.settings.importConfirmDetail')}</Typography.Text>
      </Modal>
    </Modal>
  )
}
