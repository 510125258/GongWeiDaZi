import { useEffect, useState } from 'react'
import { Alert, App, Button, Form, Input, Modal, Space } from 'antd'
import { useTranslation } from 'react-i18next'
import { clearAiConfig, normalizeBaseUrl, readAiConfig, saveAiConfig, type AiConfig } from '../lib/ai-config'
import { fetch } from '../lib/fetch'

interface FormValues {
  baseUrl: string
  apiKey?: string
  model: string
}

/** AI 设置弹窗：一个 OpenAI 兼容接口 + 一个模型名。 */
export function AiSettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const [form] = Form.useForm<FormValues>()
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (!open) return
    const cfg = readAiConfig()
    form.setFieldsValue({
      baseUrl: cfg?.baseUrl ?? '',
      apiKey: cfg?.apiKey ?? '',
      model: cfg?.model ?? '',
    })
    setTestResult(null)
  }, [open, form])

  const submit = async () => {
    let v: FormValues
    try {
      v = await form.validateFields()
    } catch {
      return
    }
    setSaving(true)
    try {
      const cfg: AiConfig = {
        baseUrl: normalizeBaseUrl(v.baseUrl),
        apiKey: v.apiKey ?? '',
        model: v.model.trim(),
      }
      saveAiConfig(cfg)
      message.success(t('aiSettings.saved', { defaultValue: '已保存' }))
      onClose()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  /** 用 GET /models 探活：能拿到 2xx 说明地址与密钥可用；不支持该端点的服务会返回 404。 */
  const test = async () => {
    let v: Pick<FormValues, 'baseUrl' | 'apiKey'>
    try {
      v = await form.validateFields(['baseUrl', 'apiKey'])
    } catch {
      return
    }
    const baseUrl = normalizeBaseUrl(v.baseUrl)
    if (!baseUrl) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        headers: v.apiKey ? { Authorization: `Bearer ${v.apiKey}` } : {},
        timeoutMs: 15_000,
      })
      if (res.ok) setTestResult({ ok: true, text: t('aiSettings.testOk', { defaultValue: '连接成功' }) })
      else setTestResult({ ok: false, text: `HTTP ${res.status}` })
    } catch (e) {
      setTestResult({ ok: false, text: (e as Error).message })
    } finally {
      setTesting(false)
    }
  }

  const clear = () => {
    clearAiConfig()
    form.resetFields()
    setTestResult(null)
    message.success(t('aiSettings.cleared', { defaultValue: '已清除 AI 配置' }))
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('aiSettings.title', { defaultValue: 'AI 设置' })}
      footer={null}
      width={520}
    >
      <Form<FormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        onValuesChange={() => setTestResult(null)}
      >
        <Form.Item
          name="baseUrl"
          label={t('aiSettings.baseUrl', { defaultValue: '接口地址（Base URL）' })}
          rules={[{ required: true, message: t('aiSettings.baseUrlRequired', { defaultValue: '请填写接口地址' }) }]}
        >
          <Input placeholder="https://api.deepseek.com/v1" autoComplete="off" />
        </Form.Item>

        <Form.Item name="apiKey" label={t('aiSettings.apiKey', { defaultValue: 'API Key' })}>
          <Input.Password placeholder="sk-..." autoComplete="off" />
        </Form.Item>

        <Form.Item
          name="model"
          label={t('aiSettings.model', { defaultValue: '模型名称' })}
          rules={[{ required: true, message: t('aiSettings.modelRequired', { defaultValue: '请填写模型名' }) }]}
        >
          <Input placeholder="deepseek-chat" autoComplete="off" />
        </Form.Item>

        {testResult && (
          <Alert
            type={testResult.ok ? 'success' : 'error'}
            showIcon
            style={{ marginBottom: 16 }}
            message={testResult.text}
          />
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
          <Space>
            <Button onClick={() => void test()} loading={testing}>
              {t('aiSettings.test', { defaultValue: '测试连接' })}
            </Button>
            <Button danger onClick={clear}>
              {t('aiSettings.clear', { defaultValue: '清除配置' })}
            </Button>
          </Space>
          <Button type="primary" onClick={() => void submit()} loading={saving}>
            {t('aiSettings.save', { defaultValue: '保存' })}
          </Button>
        </div>
      </Form>
    </Modal>
  )
}
