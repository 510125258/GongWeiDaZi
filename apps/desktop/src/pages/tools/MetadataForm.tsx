/**
 * 「文件元数据」那支的**按类型动态表单**：可改字段**随文件类型而变**（docx 有「公司」、
 * EXIF 有「相机」、MP3 有「专辑」…），所以选中文件后按**类型**读一次，把引擎回的 `可改字段`
 * 一行一个摆出来，值预填当前值。
 *
 * 三处口径：
 *  ① **按类型分别配置**：类型 = 后缀（pdf / docx / jpg…）。切换类型只换表单，各类型的改动
 *     互不干扰；同类型的多份文件共用一套配置。
 *  ② **没单独配的，按第一个配过的类型来处理**（用户口径）：但字段要**取交集**——
 *     拿「第一个配过的类型」的那几行，只保留本类型也有的字段，否则引擎会报「改不了这些字段」。
 *  ③ 只把**改过的**字段交下去（引擎的 write 只改点名的那些）；把某格清空也算改过。
 *
 * 对外只交一样东西：`values['file-metadata.perfile']`——一个 JSON，把**每一份文件的路径**
 * 映射到它最终要写的那几行（`run()` 逐份跑时直接取用）。
 */
import { useEffect, useState } from 'react'
import { InfoCircleOutlined } from '@ant-design/icons'
import { Input, Space, Spin, Tabs, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { runFileOp } from '../../client-api'
import { dirOf } from './catalog'

/** 换行符写成常量：这一层的字符串里出现反斜杠转义，改起来最容易改坏 */
const NEWLINE = String.fromCharCode(10)

type Group = {
  files: string[]
  fields: string[]
  orig: Record<string, string>
  cur: Record<string, string>
}

const extOf = (p: string): string => (p.split('.').pop() ?? '').toLowerCase()

/** 这一个类型**填了**的那几行（留空的一个字不发——用户口径「留空的表单就当作不修改处理」）。
 *  不拿「跟原值比」当判据：那样用户就没法把一个字段**清空**，也看不出哪些是他动过的。 */
function filledLines(g: Group): string[] {
  return g.fields.filter((f) => (g.cur[f] ?? '').trim() !== '').map((f) => `${f}=${g.cur[f]}`)
}

export function MetadataForm({ paths, setValues }: {
  paths: string[]
  setValues: React.Dispatch<React.SetStateAction<Record<string, string | number | boolean>>>
}) {
  const { t } = useTranslation()
  const [byExt, setByExt] = useState<Record<string, Group>>({})
  const [active, setActive] = useState('')
  const [loading, setLoading] = useState(false)

  // 读：文件集合变了就重读。**每种类型只读第一份**（同类型的字段与初值都一样，省一次往返）
  const key = paths.join('|')
  useEffect(() => {
    let cancelled = false
    if (!paths.length) {
      setByExt({})
      setActive('')
      return undefined
    }
    setLoading(true)
    void (async () => {
      const groups: Record<string, string[]> = {}
      for (const p of paths) {
        const e = extOf(p)
        if (!groups[e]) groups[e] = []
        groups[e].push(p)
      }
      const next: Record<string, Group> = {}
      for (const [ext, files] of Object.entries(groups)) {
        try {
          const r = await runFileOp<{ metadata?: Record<string, unknown>; 可改字段?: string[] }>(
            'file-metadata', { action: 'read', path: files[0] }, dirOf(files[0]),
          )
          const fields = Array.isArray(r?.可改字段) ? r.可改字段 : []
          const md = (r?.metadata ?? {}) as Record<string, unknown>
          // `orig` 存当前值（只用来做灰字提示），`cur` **从空开始**：留空 = 不改
          const orig: Record<string, string> = {}
          for (const f of fields) orig[f] = md[f] == null ? '' : String(md[f])
          next[ext] = { files, fields, orig, cur: {} }
        } catch {
          next[ext] = { files, fields: [], orig: {}, cur: {} }
        }
      }
      if (cancelled) return
      setByExt(next)
      setActive((a) => (next[a] ? a : (Object.keys(next)[0] ?? '')))
    })().finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  // 发布：每份文件最终要写的那几行。**只发本类型填过的**——没填的类型一个字都不发，
  // 跑的时候会**整份跳过**（用户口径「没有配置对应类型的元数据，此类型的文件就不作修改」）。
  useEffect(() => {
    const map: Record<string, string> = {}
    for (const g of Object.values(byExt)) {
      const lines = filledLines(g)
      if (!lines.length) continue
      for (const f of g.files) map[f] = lines.join(NEWLINE)
    }
    setValues((s) => ({ ...s, 'file-metadata.perfile': JSON.stringify(map) }))
  }, [byExt, setValues])

  if (!paths.length) {
    return (
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t('tools.meta.pickFirst', { defaultValue: '先在上面放一份文件，这里会列出它能改的字段' })}
      </Typography.Text>
    )
  }
  if (loading) return <Spin size="small" />

  const exts = Object.keys(byExt)
  if (!exts.length) {
    return (
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t('tools.meta.none', { defaultValue: '这份文件没有可改的元数据（它能读，但没给可写字段）' })}
      </Typography.Text>
    )
  }
  const g = byExt[active] ?? byExt[exts[0]]

  return (
    <Space direction="vertical" size={10} style={{ width: '100%' }}>
      {/* 类型切换用 **Tabs 当选择器**（不渲染内容）：类型多了 antd 自己把装不下的收进「更多」，
          布局不会被撑坏（壳子 `.tools-subtabs` 与列表页那套同源；列表页的二级分组已改成筛选行）。
          底下**不列文件名**——用户口径：这是**针对一类**配置，不是针对某个文件。 */}
      {exts.length > 1 && (
        <Tabs
          className="tools-subtabs"
          size="small"
          activeKey={active}
          onChange={setActive}
          tabBarStyle={{ marginBottom: 0 }}
          items={exts.map((e) => ({
            key: e,
            label: `${e.toUpperCase()}（${byExt[e].files.length}）`,
          }))}
        />
      )}

      {g.fields.length === 0 ? (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('tools.meta.none', { defaultValue: '这份文件没有可改的元数据（它能读，但没给可写字段）' })}
        </Typography.Text>
      ) : (
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          {g.fields.map((f) => (
            <div key={f} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12, flex: '0 0 84px' }}>
                {/* 字段名直接用引擎给的那份（14 种格式已经统一成中文名，别在这层再翻一遍） */}
                {f}
              </Typography.Text>
              <Input
                size="small"
                value={g.cur[f] ?? ''}
                // 空着不动它就不改；灰字是**当前值**，照着原样看得见
                placeholder={g.orig[f] || t('tools.meta.emptyValue', { defaultValue: '（空）' })}
                onChange={(e) => setByExt((s) => ({
                  ...s,
                  [active]: { ...s[active], cur: { ...s[active].cur, [f]: e.target.value } },
                }))}
              />
            </div>
          ))}
        </Space>
      )}

      {/* 一句话说清「怎么才不改」：留空即不改，灰字是当前值。
          不再单独摆「哪类没配」——没配就是空的、空的自然不改，同一个道理不必说两遍。
          样式与「多份怎么处理」那条同一个壳子（淡蓝底 + 蓝字），一眼能看见。 */}
      {g.fields.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 8,
            background: '#f0f7ff',
            border: '1px solid #d6e8ff',
          }}
        >
          <InfoCircleOutlined style={{ color: '#1677ff' }} />
          <Typography.Text strong style={{ fontSize: 12, color: '#1677ff' }}>
            {t('tools.meta.emptyMeansKeep', { defaultValue: '留空即不改（灰字＝当前值）' })}
          </Typography.Text>
        </div>
      )}
    </Space>
  )
}
