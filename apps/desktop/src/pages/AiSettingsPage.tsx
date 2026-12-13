import { useEffect, useState } from 'react'
import { Alert, App, Button, Card, Form, Input, Space, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '../components/ui/PageHeader'
import { clearAiConfig, normalizeBaseUrl, readAiConfig, saveAiConfig, type AiConfig } from '../lib/ai-config'
import { fetch } from '../lib/fetch'

interface FormValues {
  baseUrl: string
  apiKey?: string
  model: string
  visionModel?: string
}

/** AI 设置：配置一个 OpenAI 兼容的远程接口（Base URL / API Key / 模型名）。 */
export function AiSettingsPage() {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const [form] = Form.useForm<FormValues>()
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)

  const load = () => {
    const cfg = readAiConfig()
    form.setFieldsValue({
      baseUrl: cfg?.baseUrl ?? '',
      apiKey: cfg?.apiKey ?? '',
      model: cfg?.model ?? '',
      visionModel: cfg?.visionModel ?? '',
    })
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submit = async () => {
    const v = await form.validateFields()
    setSaving(true)
    try {
      const cfg: AiConfig = {
        baseUrl: normalizeBaseUrl(v.baseUrl),
        apiKey: v.apiKey ?? '',
        model: v.model.trim(),
        visionModel: v.visionModel?.trim() || undefined,
      }
      saveAiConfig(cfg)
      message.success(t('aiSettings.saved', { defaultValue: '已保存' }))
      setTestResult(null)
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  /** 用 GET /models 探活：能拿到 2xx 说明地址与密钥可用；不支持该端点的服务会返回 404。 */
  const test = async () => {
    const v = await form.validateFields(['baseUrl', 'apiKey'])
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 760 }}>
      <PageHeader
        title={t('aiSettings.title', { defaultValue: 'AI 设置' })}
        subtitle={t('aiSettings.subtitle', {
          defaultValue: '填写任意 OpenAI 兼容接口（如 DeepSeek、OpenAI、自建网关）。AI 助手会直接请求该地址，不经过任何中转服务器。',
        })}
      />

      <Card>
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
            extra={t('aiSettings.baseUrlHint', {
              defaultValue: '填到 /v1 这一层，例如 https://api.deepseek.com/v1；不要带 /chat/completions。',
            })}
          >
            <Input placeholder="https://api.deepseek.com/v1" autoComplete="off" />
          </Form.Item>

          <Form.Item
            name="apiKey"
            label={t('aiSettings.apiKey', { defaultValue: 'API Key' })}
            extra={t('aiSettings.apiKeyHint', { defaultValue: '只保存在本机；自建网关不需要密钥时可留空。' })}
          >
            <Input.Password placeholder="sk-..." autoComplete="off" />
          </Form.Item>

          <Form.Item
            name="model"
            label={t('aiSettings.model', { defaultValue: '对话模型名' })}
            rules={[{ required: true, message: t('aiSettings.modelRequired', { defaultValue: '请填写模型名' }) }]}
            extra={t('aiSettings.modelHint', { defaultValue: '例如 deepseek-chat / gpt-4o / qwen-plus。' })}
          >
            <Input placeholder="deepseek-chat" autoComplete="off" />
          </Form.Item>

          <Form.Item
            name="visionModel"
            label={t('aiSettings.visionModel', { defaultValue: '识图模型名（可选）' })}
            extra={t('aiSettings.visionModelHint', {
              defaultValue: '需要让 AI 读取图片/扫描件时填写能看图的模型，例如 qwen-vl-max；留空则不支持读图。',
            })}
          >
            <Input placeholder="qwen-vl-max" autoComplete="off" />
          </Form.Item>

          {testResult && (
            <Alert
              type={testResult.ok ? 'success' : 'error'}
              showIcon
              style={{ marginBottom: 16 }}
              message={testResult.text}
            />
          )}

          <Space wrap>
            <Button type="primary" onClick={() => void submit()} loading={saving}>
              {t('aiSettings.save', { defaultValue: '保存' })}
            </Button>
            <Button onClick={() => void test()} loading={testing}>
              {t('aiSettings.test', { defaultValue: '测试连接' })}
            </Button>
            <Button danger onClick={clear}>
              {t('aiSettings.clear', { defaultValue: '清除配置' })}
            </Button>
          </Space>
        </Form>
      </Card>

      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t('aiSettings.privacy', {
          defaultValue: '隐私：配置只存在本机；调用直接发往你填写的接口地址，本应用没有中转服务器，也不会上传你的文件。',
        })}
      </Typography.Text>
    </div>
  )
}
