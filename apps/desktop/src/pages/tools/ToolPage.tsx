/**
 * 单支工具的**独立页**：`/tools/<id>`——左栏「文件 + 选项 + 开始」，右栏「结果 / 产出」，整页撑满。
 *
 * 三条口径：
 *  1. **只吃本地文件**：不跟项目关联——从磁盘选、产出落在**源文件旁边**；生成类没有输入，
 *     产出落数据根下的「工具箱产出」（`toolOutputDir()` 给的那个确定去处）。
 *  2. **一批 = 多份各跑一遍**：只吃单文件的工具可以一次选多份，逐份跑，**一份失败不中断**
 *     （最后把失败清单摆出来）——多选一次当一份用的工具（合并/对比）不受这条影响。
 *  3. **产出只报路径**（可复制），不搬字节、不进任何库里。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { App as AntApp, Button, Card, Drawer, Empty, Input, InputNumber, Popconfirm, Select, Space, Switch, Tooltip, Typography, Upload } from 'antd'
import {
  ArrowLeftOutlined, ClearOutlined, ExportOutlined, InboxOutlined, InfoCircleOutlined, SaveOutlined,
} from '@ant-design/icons'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { Link, useParams } from 'react-router-dom'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { useTranslation } from 'react-i18next'
import { openLocalPath, runFileOp, toolOutputDir } from '../../client-api'
import { TOOLS, buildArgs, defOf, dirOf, nameOf, type OptSpec } from './catalog'
import { ToolPreview, toolModeOf } from './ToolPreview'
import { PreviewToolbar, type PreviewToolHandle, type PreviewToolState } from '../../components/PreviewToolbar'
import { LogoLoading } from '../../components/ui/LogoLoading'
import { saveAllToFolder, saveAsCopy, stageDroppedFile, writeReadoutText } from './file-actions'
import { readoutText } from './readout'
import { bumpToolUsage } from '../../lib/tool-usage'
import { ToolFileInfo } from './ToolFileInfo'
import { MetadataForm } from './MetadataForm'
import { FileRow, SortableFileRow } from './FileRow'

const FORM_W = 380

/** 把一次跑出来的东西里「看起来是路径」的挑出来（`pdf-info` 这类返回的是概况对象）。 */
function pathish(r: unknown): string[] {
  return (Array.isArray(r) ? (r as unknown[]) : [r])
    .map((x) => String(x))
    .filter((x) => /^[A-Za-z]:[\\/]/.test(x) || x.startsWith('\\\\'))
}

export function ToolPage() {
  const { toolId } = useParams<{ toolId: string }>()
  const { t } = useTranslation()
  // ⚠️ **静态 `message` 在这儿不上屏**（全站都用 `App.useApp()` 这套：`<AntApp>` 还指定了
  //    `getContainer`；工具箱这两支是唯一漏网的，提示一直静默丢掉）
  const { message } = AntApp.useApp()
  const tool = useMemo(() => TOOLS.find((x) => x.id === toolId), [toolId])

  const [picked, setPicked] = useState<string[]>([])
  const [values, setValues] = useState<Record<string, string | number | boolean>>({})
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<unknown>(null)
  const [progress, setProgress] = useState('')
  /** 右栏正在预览的那份（绝对路径）；跑完自动落到第一份产出上 */
  const [previewPath, setPreviewPath] = useState<string | null>(null)
  /** 窄窗（< 900）：左右两栏**竖着摞**。左栏写死 380，窗口一窄就把预览挤成 9px，
   *  到处冒横向滚动条——这不是「预览内容太宽」，是**布局没自适应**。 */
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < 900)
  /** **全屏打在这一层**（卡片外面）：连标题栏一起全屏。
   *  ⚠️ 打在卡片 body 里那个 div 上时，一全屏标题栏（含工具条里的全屏键）就没了 —— 那是退出的唯一入口。 */
  const previewAreaRef = useRef<HTMLDivElement>(null)
  /** 文件信息侧滑面板开着没（入口在预览标题栏那颗「文件信息」） */
  const [infoOpen, setInfoOpen] = useState(false)
  /** 预览工具条（与目录树那边**同一支** `PreviewToolbar`）：句柄经它调查看器，状态由查看器上报 */
  const previewHandle = useRef<PreviewToolHandle>(null)   // 与 FilePreviewPanel 同一个写法（可空由 ref 自己带）
  const [previewState, setPreviewState] = useState<PreviewToolState>({})
  /** 「待处理」那一列可拖拽排序——**顺序是有意义的**（合并按它、逐份也按它），所以让人自己摆。
   *  传感器与 `ProjectsPage` 同一套（PointerSensor + 6px 激活距离），免得点按钮被判成拖拽。 */
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const onDragEnd = (e: DragEndEvent) => {
    const from = String(e.active.id)
    const to = e.over ? String(e.over.id) : ''
    if (!to || from === to) return
    setPicked((list) => {
      const i = list.indexOf(from)
      const j = list.indexOf(to)
      return i < 0 || j < 0 ? list : arrayMove(list, i, j)
    })
  }

  if (!tool) {
    return (
      <div style={{ padding: 32 }}>
        <Empty description={t('tools.notFound', { defaultValue: '没有这支工具（链接可能过时了）' })}>
          <Link to="/tools">
            <Button type="primary">{t('tools.back', { defaultValue: '返回工具箱' })}</Button>
          </Link>
        </Empty>
      </div>
    )
  }

  /** 一批多选只对「只吃单文件」的工具开放：多选的（合并/对比）本来就要自己把一批凑齐 */
  /** 这一次跑出来的文件（概况类返回对象，这里是空的）——左栏列表与右栏预览都用它 */
  const outs = useMemo(() => pathish(result), [result])
  // 换工具就把上一支的东西清掉：同一个组件实例会**跨工具复用**（路由参数变了但没卸载），
  // 不清的话上一支选的文件、产出、预览会跟着到下一支，而后缀未必匹配（真机走查里预览停在上一份）。
  useEffect(() => {
    setPicked([])
    setValues({})
    setResult(null)
    setPreviewPath(null)
  }, [tool.id])

  /** 这一支卡对「多份」的处理方式：多选的卡看它自己的声明，其余一律逐份 */

  // 默认值走 `defOf`（挂了 `defKey` 的按当前语言显示）——与引擎那头同源，见 catalog 里的说明
  const valOf = (spec: OptSpec): string | number | boolean => values[`${tool.id}.${spec.key}`] ?? defOf(spec)

  /** 选项标签：通用标签住 `tools.optkey.<键>`；「值」那种要看模式的，先去 `tools.optval` 里找。 */
  const optLabel = (spec: OptSpec): string => {
    if (spec.key === 'value') {
      const modeSpec = (tool.opts ?? []).find((o) => o.kind === 'select' && (o.key === 'mode' || o.key === 'by'))
      if (modeSpec) {
        const byMode = t(`tools.optval.${modeSpec.key}.${String(valOf(modeSpec))}`, { defaultValue: '' })
        if (byMode) return String(byMode)
      }
    }
    return String(t(`tools.optkey.${spec.key}`, { defaultValue: spec.key }))
  }

  /** 拖进来的一份（antd `beforeUpload` 逐个给）。⚠️ **页面上拿不到真实路径**——WebView2 的
   *  HTML5 拖放只在 `File` 上给名字与字节（Tauri 的 `File.path` 补丁在 v2 没了，窗口级拖放
   *  为了不废掉目录树拖拽是关的），所以先把字节写到 `<工具箱产出>/拖入/`，产出也就落在那旁边。 */
  /** 拖进来的一份（antd `beforeUpload` 逐个给）：落盘后加进「待处理」。
   *  落盘那支在 `file-actions`（弹窗里也用同一条路）。 */
  const stageOne = async (f: File) => {
    const fits = tool.exts.includes('*') || tool.exts.includes((f.name.split('.').pop() ?? '').toLowerCase())
    if (!fits) {
      message.warning(t('tools.dropNoMatch', { defaultValue: '这个文件这支工具处理不了（支持：%s）' })
        .replace('%s', tool.exts.join(' / ')))
      return
    }
    try {
      const p = await stageDroppedFile(f)
      setPicked((s) => [...s, p])   // 来几份算几份
      setResult(null)
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err))
    }
  }

  /** 另存为（预览标题栏、文件列表两处共用） */
  const onSaveAs = async (p: string) => {
    try {
      if (await saveAsCopy(p)) message.success(t('tools.saveAsDone', { defaultValue: '已另存一份' }))
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e))
    }
  }

  /** 一次另存全部产出到指定文件夹（不覆盖同名，自动让开成「名字 (2)」并回报） */
  const onSaveAll = async () => {
    try {
      const r = await saveAllToFolder(outs)
      if (!r.ok) return
      message.success(r.renamed.length
        ? t('tools.saveAllDoneRenamed', { defaultValue: '已存 %d 份，其中 %d 份重名已自动让开' })
          .replace('%d', String(r.ok)).replace('%d', String(r.renamed.length))
        : t('tools.saveAllDone', { defaultValue: '已存 %d 份' }).replace('%d', String(r.ok)))
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e))
    }
  }

  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < 900)
    on()
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])

  // 换一份文件就把工具条读数清掉（百分比/页码是上一份的）
  useEffect(() => {
    setPreviewState({})
  }, [previewPath])

  const pick = async () => {
    const sel = await openDialog({
      multiple: true,   // 来几份算几份：单选题材的工具也允许一次选多份，逐份跑
      filters: tool.exts.includes('*') ? [] : [{ name: tool.group, extensions: tool.exts }],
    })
    if (!sel) return
    // 用户口径：**再来一次是往里加，不是换一批**——原来「换一批」在这里、追加要走标题栏那颗
    // 「添加文件」的弹窗；那颗已经撤掉，加文件只剩「拖进来」和「点这里选」两条路，都该是追加。
    // 已经在清单里的跳过（同一份重复加没有意义），但**不动已有顺序**——顺序是有意义的（合并按它）。
    const add = Array.isArray(sel) ? sel : [sel]
    setPicked((s) => [...s, ...add.filter((p) => !s.includes(p))])
    setResult(null)
  }

  const ready = tool.noInput || picked.length > 0

  /** **清空两份列表**（待处理 + 已生成）——用户口径：标题栏一颗按钮，两边一起清。
   *
   *  ⚠️ 只说清「列表」：**盘上的文件一个都不动**，产出照旧在原处、随时能再从磁盘选回来。
   *     预览要一起复位——不然会停在「哪张列表里都没有的那份」上（列表空了、右边还在显示它）。
   */
  const clearLists = () => {
    setPicked([])
    setResult(null)
    setPreviewPath(null)
  }

  /** 一次 op 的返回值 → **产出路径**（右栏预览、左栏「已生成」都吃这一份）。
   *
   *  ⚠️ 两件事必须一起做，少了哪件都是之前踩过的 bug：
   *   ① **概况类**（`pdf-info` / 图片信息 / 批注…）返回的是**读数对象**、不产文件——
   *      不能丢（丢了右栏会拿空数组去渲染，屏上就是「页数空着、文本层：没有」这种**假结论**），
   *      也不能直接上屏（用户口径：预览区只放预览）⇒ **落成 txt，走预览**。
   *   ② 字典里**也可能带着产出**（`batch-rename` 的 `renamed`），一并收进「已生成」。
   *
   *  txt 落在源文件旁边（`file-actions.writeReadoutText`）；标签跟界面语言走（`readout.ts`）。 */
  const collect = async (r: unknown, src: string): Promise<string[]> => {
    const made = pathish(r)
    if (made.length) return made
    if (!r || typeof r !== 'object' || Array.isArray(r)) return []
    const obj = r as Record<string, unknown>
    const nested = Object.values(obj).flatMap((v) => (Array.isArray(v) ? pathish(v) : []))
    try {
      return [...nested, await writeReadoutText(src, readoutText(t, tool.id, obj))]
    } catch (e) {
      // 读数的 txt 落不下来（目录只读又退不回工具箱产出）：别让它把整趟跑搞成失败
      message.warning(e instanceof Error ? e.message : String(e))
      return nested
    }
  }

  const run = async () => {
    setBusy(true)
    setResult(null)
    // 记一次「常用」：**点了开始、真去跑**才算（打开工具页看一眼不算）。
    // 放在这里而不是 `runFileOp` 里——那里只拿得到 `op`，而六张转出卡是**共用同一个 op** 的，
    // 按 op 记会把它们混成一支。
    bumpToolUsage(tool.id)
    try {
      // 一批：逐份跑，**失败了不中断**——最后把失败清单摆出来（一份失败不该让其余几份白跑）
      // 只吃单文件的工具：**给几份就跑几遍**（不再有开关）；合并/对比类一次把全部交上去
      if (!tool.multi && !tool.noInput) {
        const outs: string[] = []
        const fails: string[] = []
        let skipped = 0   // 「文件元数据」里没配对应类型的那些：整份不动，也不算失败
        for (let i = 0; i < picked.length; i += 1) {
          const p = picked[i]
          setProgress(`${i + 1}/${picked.length}`)
          try {
            const a = buildArgs(tool, values, [p])
            // 「文件元数据」按**每份文件自己的类型**那份配置写（表单把最终结果发布在
            // `file-metadata.perfile`：路径 → 要写的那几行）。**没配对应类型的整份跳过**——
            // 用户口径「没有配置对应类型的元数据，此类型的文件就不作修改」；也不能带着空
            // `data` 去调引擎（它会报「write 至少要给一项」）。
            // 「文件元数据」这一支只有写入；**留空/没配的整份跳过**（不带着空 data 去调引擎）。
            if (tool.id === 'file-metadata') {
              let map: Record<string, string> = {}
              try {
                map = JSON.parse(String(values['file-metadata.perfile'] ?? '{}')) as Record<string, string>
              } catch { /* 解析不了就当没配 */ }
              if (!map[p]) {
                skipped += 1
                continue
              }
              a.data = map[p]
            }
            const r = await runFileOp(tool.op ?? tool.id, a, dirOf(p))
            outs.push(...(await collect(r, p)))
          } catch (e) {
            fails.push(`${nameOf(p)}：${e instanceof Error ? e.message : String(e)}`)
          }
        }
        // 交上去的**一律是路径**：真产出，或者概况类那份 txt
        setResult(outs)
        if (skipped) {
          message.info(t('tools.meta.skipped', { defaultValue: '有 %d 份没配对应类型的元数据，未改动' })
            .replace('%d', String(skipped)))
        }
        if (outs.length) setPreviewPath(outs[0])
        // 成绩单只报**实际跑过的**：被跳过的（元数据里没填的）既不是成功也不是失败——
        // 原来按 `picked.length` 算，于是「显示成功、已生成里却是空的」（用户报的）。
        const ranCount = picked.length - skipped
        // 成绩单走**浮层**：那块卡只放预览（用户口径），状态类的东西不占版面。
        // ⚠️ **出错的必须说，哪怕只有一份**——原来这颗 `if` 只管「多份」和「全被跳过」，
        //    于是单份跑挂时屏幕上**一点动静都没有**（失败被静默吞掉，最气人的那种）。
        //    失败原因跟在后面，别只报个数。
        if (fails.length) {
          const head = ranCount > 1
            ? t('tools.batchDone', { defaultValue: '完成：成功 %d 份，失败 %d 份' })
              .replace('%d', String(ranCount - fails.length)).replace('%d', String(fails.length))
            : ''
          message.error({ content: [head, ...fails.slice(0, 5)].filter(Boolean).join('\n'), duration: 8 })
        } else if (ranCount > 1) {
          message.success(t('tools.batchDone', { defaultValue: '完成：成功 %d 份，失败 %d 份' })
            .replace('%d', String(ranCount)).replace('%d', '0'))
        }
      } else {
        const args = buildArgs(tool, values, picked, tool.noInput ? await toolOutputDir() : undefined)
        const r = await runFileOp(tool.op ?? tool.id, args, picked.length ? dirOf(picked[0]) : undefined)
        const outs = await collect(r, picked[0] ?? (await toolOutputDir()))
        setResult(outs)
        if (outs.length) setPreviewPath(outs[0])
      }
    } catch (e) {
      // 报错也走浮层——引擎给的本来就是人话，别再包一层
      message.error({ content: e instanceof Error ? e.message : String(e), duration: 8 })
    } finally {
      setProgress('')
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, boxSizing: 'border-box' }}>
      {/* ── 头：导航只放一个**返回图标**（字放在悬停提示里），标题与说明同一行 ──
          头下面**不画分割线**（用户口径）：线一去，头和体就是同一片，靠间距分层即可。 */}
      <div style={{ padding: '14px 22px 4px', flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 10 }}>
        <Tooltip title={t('tools.back', { defaultValue: '返回工具箱' })}>
          <Link to="/tools" aria-label={t('tools.back', { defaultValue: '返回工具箱' })}>
            <Button type="text" size="small" icon={<ArrowLeftOutlined />} />
          </Link>
        </Tooltip>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <span style={{ fontSize: 16, color: 'rgba(0,0,0,.88)', display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
            <span style={{ color: '#1677ff', display: 'inline-flex' }}>{tool.icon}</span>
            {t(`tools.tool.${tool.id}.name`, { defaultValue: tool.id })}
          </span>
          <Typography.Text
            type="secondary"
            style={{ fontSize: 12, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {t(`tools.tool.${tool.id}.desc`, { defaultValue: '' })}
          </Typography.Text>
        </div>
      </div>

      {/* ── 体：左表单 / 右结果 ───────────────────────────────────────── */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16, padding: '12px 22px 16px', boxSizing: 'border-box', flexDirection: narrow ? 'column' : 'row', overflowY: narrow ? 'auto' : 'hidden', overflowX: 'hidden' }}>
        {/* 左栏：宽窗时表单自己滚、「开始」钉在底部；窄窗时整栏铺满一行，跟着外层滚 */}
        <div style={{ flex: narrow ? '0 0 auto' : `0 0 ${FORM_W}px`, width: narrow ? '100%' : FORM_W, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ flex: narrow ? '0 0 auto' : 1, minHeight: 0, overflowY: narrow ? 'visible' : 'auto', display: 'flex', flexDirection: 'column', gap: 12, paddingRight: narrow ? 0 : 4 }}>
          {/* **文件与「待处理」是同一张卡**（用户口径：合并）——拖拽区在上、已加进来的清单在下。
              两者本来就是一件事（往这儿加、加进来的都在这儿），拆成两张反而要来回对。
              生成类没有输入文件，整块不给。 */}
          {!tool.noInput && (
            <Card
              size="small"
              title={<span style={{ color: '#1677ff' }}>{t('tools.listInput', { defaultValue: '待处理（%d）' }).replace('%d', String(picked.length))}</span>}
              extra={(
                // **一份按钮清两份列表**（待处理 + 已生成）——用户口径。
                // 二次确认与行删除同一套口径：**只是从列表里去掉，盘上的文件不动**。
                <Popconfirm
                  title={t('tools.clearConfirm', { defaultValue: '清空「待处理」和「已生成」两份列表？' })}
                  description={t('tools.clearHint', { defaultValue: '只是把它们从列表里去掉，磁盘上的文件不动' })}
                  onConfirm={clearLists}
                >
                  <Button
                    size="small"
                    type="text"
                    danger
                    // 图标自己压到 12px：默认那股跟标题一样大，摆在标题栏里显得比字还重
                    icon={<ClearOutlined style={{ fontSize: 12 }} />}
                    disabled={!picked.length && !outs.length}
                  >
                    {t('tools.clearAll', { defaultValue: '清空' })}
                  </Button>
                </Popconfirm>
              )}
            >
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                {/* 拖拽用 antd 的 `Upload.Dragger`（悬停高亮、多文件、文案样式都是它自带的）。
                    ⚠️ `openFileDialogOnClick={false}`：**点这一块不弹东西**——选文件走下面那个按钮，
                    那条路用的是系统对话框、拿到的是**真实路径**，产出就落在原文件旁边；
                    而 Upload 这条路（拖进来的 File）拿不到路径，只能把字节复制一份再处理。
                    所以这里的分工要摆在明面上：按钮管「选」，框管「拖」。 */}
                {/* 拖拽区用 **antd 原样式**（`ant-upload-drag-icon/-text/-hint` 那几层照原样摆），
                    只把默认文案换掉——它写的是「上传」，工具箱一个字都不上传，不能照抄。
                    ⚠️ `openFileDialogOnClick={false}` + 外面自己 onClick：**点击走系统对话框**
                    （拿得到真实路径 ⇒ 产出落在原文件旁边），**拖入走 antd 那条**（拖进来的 `File`
                    没有路径，只能复制一份再处理）。这样「点击或拖拽」两句话都算数，样式仍是 antd 的。 */}
                <div onClick={() => void pick()} style={{ cursor: 'pointer' }}>
                  <Upload.Dragger
                    multiple
                    showUploadList={false}
                    openFileDialogOnClick={false}
                    beforeUpload={(file) => {
                      void stageOne(file)
                      return Upload.LIST_IGNORE      // 只把字节落盘，别让 antd 真去「上传」
                    }}
                  >
                    <p className="ant-upload-drag-icon"><InboxOutlined /></p>
                    <p className="ant-upload-text">{t('tools.dropText', { defaultValue: '点击或拖拽文件到此处' })}</p>
                    <p className="ant-upload-hint">
                      {tool.exts.includes('*')
                        ? t('tools.anyFile', { defaultValue: '什么文件都行' })
                        : t('tools.accepts', { defaultValue: '支持：' }) + tool.exts.join(' / ')}
                    </p>
                  </Upload.Dragger>
                </div>

              {/* 已加进来的清单：紧跟拖拽区下面，一眼看全。点一行，右边就出预览。 */}
              {picked.length > 0 && (
              <Space direction="vertical" size={2} style={{ width: '100%' }}>
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                  <SortableContext items={picked} strategy={verticalListSortingStrategy}>
                    {picked.map((p, i) => (
                      <SortableFileRow
                        key={p}
                        id={p}
                        index={picked.length > 1 ? i + 1 : undefined}
                        name={nameOf(p)}
                        active={previewPath === p}
                        onPreview={() => setPreviewPath(p)}
                        onSave={() => void onSaveAs(p)}
                        onRemove={() => {
                          setPicked((s) => s.filter((x) => x !== p))
                          setResult(null)
                          if (previewPath === p) setPreviewPath(null)
                        }}
                      />
                    ))}
                  </SortableContext>
                </DndContext>
              </Space>
              )}
              </Space>
            </Card>
          )}

          {/* 选项 */}
          {(tool.opts ?? []).length > 0 && (
            <Card size="small" title={t('tools.section.options', { defaultValue: '选项' })}>
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                {(tool.opts ?? []).map((spec) => (
                  <div key={spec.key} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12, flex: '0 0 84px' }}>
                      {/* ⚠️ 标签住在 `tools.optkey.<键>`（**按选项键共享**，不是按工具分）；「值」那种跟着模式走 */}
                      {optLabel(spec)}
                    </Typography.Text>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      {spec.kind === 'select' && (
                        <Select
                          size="small"
                          style={{ width: '100%' }}
                          value={String(valOf(spec))}
                          onChange={(v) => setValues((s) => ({ ...s, [`${tool.id}.${spec.key}`]: v }))}
                          options={(spec.options ?? []).map((o) => ({
                            value: o,
                            label: t(`tools.optv.${spec.key}.${o}`, { defaultValue: o }),
                          }))}
                        />
                      )}
                      {spec.kind === 'number' && (
                        <InputNumber
                          size="small"
                          style={{ width: '100%' }}
                          min={spec.min}
                          max={spec.max}
                          value={Number(valOf(spec))}
                          onChange={(v) => setValues((s) => ({ ...s, [`${tool.id}.${spec.key}`]: Number(v) || 0 }))}
                        />
                      )}
                      {spec.kind === 'text' && (
                        <Input
                          size="small"
                          value={String(valOf(spec))}
                          onChange={(e) => setValues((s) => ({ ...s, [`${tool.id}.${spec.key}`]: e.target.value }))}
                        />
                      )}
                      {/* 多行：邮件合并的数据（一行字段名 + 每行一条）必须用它 —— 单行 Input 装不下换行 */}
                      {spec.kind === 'textarea' && (
                        <Input.TextArea
                          size="small"
                          rows={4}
                          value={String(valOf(spec))}
                          onChange={(e) => setValues((s) => ({ ...s, [`${tool.id}.${spec.key}`]: e.target.value }))}
                        />
                      )}
                      {spec.kind === 'switch' && (
                        <Switch
                          size="small"
                          checked={Boolean(valOf(spec))}
                          onChange={(v) => setValues((s) => ({ ...s, [`${tool.id}.${spec.key}`]: v }))}
                        />
                      )}
                    </div>
                  </div>
                ))}
              </Space>
            </Card>
          )}

          {/* 「文件元数据」那一支：字段随文件而变，所以读一次文件把**可改字段一行一个**摆出来 */}
          {tool.id === 'file-metadata' && (
            <Card size="small" title={t('tools.meta.title', { defaultValue: '可改的元数据' })}>
              <MetadataForm paths={picked} setValues={setValues} />
            </Card>
          )}

              {/* **已生成**：永远在末尾（用户口径）；没跑过就给一句话，卡片位置不跳 */}
          {(
            <Card
              size="small"
              title={<span style={{ color: '#52c41a' }}>{t('tools.listOutput', { defaultValue: '已生成（%d）' }).replace('%d', String(outs.length))}</span>}
              extra={outs.length > 0 ? (
                // 一次把**这一批产出**都存到用户挑的文件夹（用户口径：一次保存所有文件到指定文件夹）
                <Button size="small" type="text" icon={<SaveOutlined />} onClick={() => void onSaveAll()}>
                  {t('tools.saveAs', { defaultValue: '另存为' })}
                </Button>
              ) : undefined}
            >
              {outs.length === 0 ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('tools.noResultYet', { defaultValue: '跑完的产出会显示在这里' })}
                </Typography.Text>
              ) : (
              <Space direction="vertical" size={2} style={{ width: '100%' }}>
                {outs.map((p, i) => (
                  <FileRow
                    key={p}
                    index={outs.length > 1 ? i + 1 : undefined}
                    name={nameOf(p)}
                    active={previewPath === p}
                    onPreview={() => setPreviewPath(p)}
                    onSave={() => void onSaveAs(p)}
                  />
                ))}
              </Space>
              )}
            </Card>
          )}

          </div>

          {/* 「开始」钉在底部：上面表单区自己滚，这一格不随内容滚走（用户口径：**不要那道分割线**） */}
          <div style={{ flex: '0 0 auto', marginTop: 12 }}>
            <Button
              type="primary"
              block
              // ⚠️ `disabled` 只管「还没选够文件」这一件事，跑起来交给 `loading`：
              //    两者都开的话按钮是 disabled 灰，加载环也跟着暗下去，看着像卡死。
              //    `loading` 自己就挡住点击，不用再叠一个 disabled。
              disabled={!ready}
              loading={busy}
              onClick={() => void run()}
            >
              {busy
                ? (progress
                  ? `${t('tools.running', { defaultValue: '处理中…' })} ${progress}`
                  : t('tools.running', { defaultValue: '处理中…' }))
                : picked.length > 1
                  // 要给几份、会跑几遍，写在按钮上最省事——不用再来一行说明
                  ? t('tools.runMany', { defaultValue: '开始（%d 份）' }).replace('%d', String(picked.length))
                  : t('tools.run', { defaultValue: '开始' })}
            </Button>
          </div>
        </div>

        {/* 右栏：**预览**（原文件与生成的文件都在这儿看效果）。
            非文件型的结果（`pdf-info` 那类读数）在没有选中文件时顶上来显示。 */}
        {/* ⚠️ **全屏目标套在卡片外面**：原来打在卡片 body 里那个 div 上，一全屏标题栏（文件名、
            另存为、工具条）就跟着没了 —— 而工具条里的全屏键正是退出的唯一入口。
            目录树那侧（`FilePreviewPanel` 的 `.preview-area`）也是这个套法：**连标题栏一起全屏**。 */}
        <div
          ref={previewAreaRef}
          className="tools-preview-area"
          style={{
            flex: narrow ? '0 0 auto' : 1,
            minWidth: 0,
            minHeight: narrow ? 420 : 0,
            height: narrow ? '70vh' : undefined,
            display: 'flex',
            flexDirection: 'column',
            // 给右下角那组浮动按钮当地标
            position: 'relative',
          }}
        >
        <Card
          size="small"
          style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
          // 横向一律不出滚动条（自适应由各查看器自己负责：图片 fit page、PDF 按宽、文本折行）
          // ⚠️ `position: relative` 是给下面那层加载遮罩当地标用的（`.logo-loading--overlay`
          //    是 `absolute inset:0`，父级不是相对定位就会漫到整页去）
          styles={{ body: { position: 'relative', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', display: 'flex', flexDirection: 'column' } }}
          title={<span style={{ display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' }}>{previewPath ? nameOf(previewPath) : t('tools.section.result', { defaultValue: '结果' })}</span>}
          extra={previewPath ? (
            <Space size={2}>
              {/* 目录树右侧那套工具条原样搬来（适配/缩放/翻页/全屏它自己带），预览设置与那边一致。
                  「另存为」「文件信息」不在这儿了 —— 用户口径：挪到**预览区右下角浮着**（见下面）。 */}
              <PreviewToolbar
                mode={toolModeOf(nameOf(previewPath))}
                handle={previewHandle}
                state={previewState}
                fullscreenTarget={previewAreaRef}
                onClose={() => setPreviewPath(null)}
              />
            </Space>
          ) : undefined}
        >
          {previewPath ? (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: '#fff' }}>
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', marginTop: 4 }}>
                <ToolPreview
                  path={previewPath}
                  name={nameOf(previewPath)}
                  handleRef={previewHandle}
                  onToolState={setPreviewState}
                />
              </div>
              {/* 文件信息**不摆在这儿了**——搬去侧滑面板（标题栏那颗「文件信息」）。
                  原来它顶在预览底下、与预览零间距，两块钱贴着；而且预览区被它挤掉一截高度。 */}
            </div>
          ) : (
            /* ⚠️ **这块区只放预览**（用户口径）。产出路径不在这儿抄（左栏「已生成」列着，
               点一下就能预览）；概况类读数也不在这儿铺（已经落成 txt 走预览了）。
               所以没得预览时，只剩一句指路的话。 */
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={outs.length
                ? t('tools.previewPickOutput', { defaultValue: '产出都在左边「已生成」里——点一份就能在这儿看' })
                : t('tools.previewPick', { defaultValue: '左边列表里点一份文件，这里就出效果' })}
              style={{ marginTop: 48 }}
            />
          )}
          {/* 跑起来时盖住**整块预览区**、水平垂直居中（`.logo-loading` 自己是 flex 居中，
              `--overlay` 只负责铺满父级）——与目录树那侧、与启动页是同一套视觉。
              用 `overlay` 而不是把内容换掉：文件与预览保持挂载，跑完不用重建。 */}
          {busy && <LogoLoading variant="overlay" />}
        </Card>
        {/* 「另存为」「文件信息」**浮在预览区右下角**（用户口径）——原来挂在预览标题栏，
            与工具条挤在一行。浮着不占排版、也不抢标题栏的位置。
            ⚠️ 它们在这个 wrapper **里面**：全屏时跟着一起进（全屏目标就是这一层）。
            入口带字：裸图标用户看不见。 */}
        {previewPath && (
          <div className="tools-preview-float">
            {/* 三颗**同一套样式**（磨砂玻璃，见 index.css 的 `.tools-preview-float`）——
                用户口径：不要一轻一重。
                「打开」与文件信息面板里那颗同义：**用系统默认程序打开这份文件**。 */}
            <Button icon={<ExportOutlined />} onClick={() => void openLocalPath(previewPath).catch((e) => message.error(String(e)))}>
              {t('tools.open', { defaultValue: '打开' })}
            </Button>
            <Button icon={<SaveOutlined />} onClick={() => void onSaveAs(previewPath)}>
              {t('tools.saveAs', { defaultValue: '另存为' })}
            </Button>
            <Button icon={<InfoCircleOutlined />} onClick={() => setInfoOpen(true)}>
              {/* ⚠️ 复用已有的 `tools.fileinfo.title`（五种语言都有）——别再起一个 `tools.fileInfo`
                  的同义词键：同一个词两处住，迟早分叉 */}
              {t('tools.fileinfo.title', { defaultValue: '文件信息' })}
            </Button>
          </div>
        )}
        </div>
        {/* 文件信息：**侧滑面板**（原来是预览下面那张表）。跟着**当前预览的那份**走 ——
            预览一换，面板里就是新那份的信息。 */}
        <Drawer
          open={infoOpen && !!previewPath}
          onClose={() => setInfoOpen(false)}
          placement="right"
          width={380}
          title={<span style={{ display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' }}>{previewPath ? nameOf(previewPath) : ''}</span>}
        >
          {previewPath && <ToolFileInfo path={previewPath} />}
        </Drawer>
      </div>

    </div>
  )
}
