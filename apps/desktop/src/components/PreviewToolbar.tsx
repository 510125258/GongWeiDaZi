import { App, Button, Divider, Dropdown, Tooltip, Typography } from 'antd'
import {
  BorderOutlined,
  BuildOutlined,
  ClearOutlined,
  CloseOutlined,
  ColumnWidthOutlined,
  DownloadOutlined,
  FontSizeOutlined,
  HistoryOutlined,
  LeftOutlined,
  MenuOutlined,
  MergeCellsOutlined,
  MinusOutlined,
  PlusOutlined,
  RedoOutlined,
  RightOutlined,
  RollbackOutlined,
  ShareAltOutlined,
  UndoOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { PreviewFullscreenButton } from './PreviewFullscreenButton'

export type PreviewToolMode = 'office' | 'pdf' | 'image' | 'text' | 'canvas' | 'binary'

export interface PreviewToolHandle {
  zoomIn(): void
  zoomOut(): void
  resetZoom(): void
  fitPage?(): void
  fitWidth?(): void
  prevPage?(): void
  nextPage?(): void
}

export interface PreviewToolState {
  zoomPct?: number
  page?: number
  total?: number
  fit?: 'page' | 'width' | 'none'
}

/** 通用预览工具条（放预览区标题卡片右侧）：按 mode 渲染按钮组，全屏/下载/关闭恒在。
 *  缩放/适配/翻页一律经 handle（父级传预览组件的 ref 对象，点击时读 .current，规避
 *  useImperativeHandle 挂载时序）调内部方法；zoomPct/page/total/fit 由各组件经
 *  onToolState 上报、从 state 读取展示。 */
/** **编辑态那一格**：撤销/重做 + 缩放/适配。
 *
 *  iCook（`.ick`）两半都填；**报表设计器只填撤销/重做那一半**（那张纸不吃缩放），
 *  所以下面那几个 zoom 字段是**可选**的 —— 而缩放/适配那一组本来就按 `mode` 决定画不画
 *  （报表是 html，`hasFit`/`hasZoom` 都是 false），少填几个不会在屏幕上少画一颗按钮。
 *  用户口径 2026-10-09：「撤销/重做放到顶部标题栏中」。 */
export type PreviewEditorHandle = {
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void
  zoomPct?: number
  zoomIn?: () => void
  zoomOut?: () => void
  resetZoom?: () => void
  /** 自适应页面 / 宽度（编辑态也有那两颗按钮了，见 `useICanvasDoc.fitPage`） */
  fitPage?: () => void
  fitWidth?: () => void
  fit?: 'page' | 'width' | 'none'
  /** **一键整理**（只有 iCook 给）：见 `useICanvasDoc.tidy` / `i-canvas-tidy.ts`。
   *  报表设计器没有这一位 ⇒ 那一栏不画这颗按钮（几颗入口都是可选的，同上面那条注释）。 */
  tidy?: () => void
  /** **清理空文本框**（只有 iCook 给）：删除 OCR 留下的空块，见 `useICanvasDoc.cleanup`。
   *  返回 false = 没有空块（工具条据此说一句，别让按钮看起来没反应）。 */
  cleanup?: () => boolean
  /** **字号还原**（只有 iCook 给）：按扫描件比例放大识别字号，见 `useICanvasDoc.restoreFonts`。
   *  返回 false = 字号已经合适 / 全是手工字号。 */
  restoreFonts?: () => boolean
  /** **全文合并断行**（只有 iCook 给）：把识别留下的硬换行接回去，见 `useICanvasDoc.mergeLines`。
   *  返回 false = 没有可接的断行。 */
  mergeLines?: () => boolean
}

export function PreviewToolbar({
  mode,
  handle,
  state,
  fullscreenTarget,
  onClose,
  onVersionHistory,
  onShare,
  shareDisabled,
  onDesign,
  designLabel,
  reportExport,
  designing,
  onExitEdit,
  editor,
}: {
  mode: PreviewToolMode
  handle?: React.RefObject<PreviewToolHandle | null> | null
  state?: PreviewToolState
  fullscreenTarget: React.RefObject<HTMLElement | null>
  onClose: () => void
  /** 可选：传入则在工具条渲染「版本历史」按钮（版本管理入口） */
  onVersionHistory?: () => void
  /** 可选：传入则渲染「分享」按钮（生成云端分享链接）；shareDisabled=true 时按钮置灰（仅表格与网页类可分享） */
  onShare?: () => void
  shareDisabled?: boolean
  /** 可选：**可设计的产物**（报表 / 文档 / 演示三族的 run）才传。渲染一颗带文案的主色按钮
   *  ——与项目树右键那颗是**同一个编辑器**（三栏设计器），这里只是把入口从树上搬到预览里，
   *  别再做成两套。 */
  onDesign?: () => void
  /** 那颗按钮上写什么（**各族各自的语言包键**：报表「设计报表」、文档「设计文档」）。
   *  不传时退回报表那句——`ai.report.design.menu` 是这颗按钮诞生时的原话。 */
  designLabel?: string
  /** 可选：**可导出的产物**（报表 / 文档族的 run）才传。渲染一颗「导出」下拉。
   *  入口挂在产物文件上而不是聊天卡上——卡片会随会话消失，见 lib/report-actions.ts。
   *
   *  **道具名保持 `reportExport` 不动**（第 3 期 E 块）：它本来就是「导出那个道具」，
   *  而改名的收益小于把刚落的那套断言再动一遍的风险。带族名的是**文案**——那一样要按族换
   *  （报表三样、文档四样、演示三样各有一套词），所以文案**不在这里写**。
   *
   *  菜单里那几项**由调用方给**（`items`，`components/artifact-export` 的 `exportMenuItems`）：
   *  各族能导出的东西不同（文档有 DOCX、演示有 PPTX），这一栏只画那颗按钮与菜单壳子。
   *  选中哪一项经 `onExport(key)` 原样发回去——**这一栏不认识 kind**，
   *  所以它既不 import 报表的词表、也不 import 文档的。 */
  reportExport?: {
    busy?: string | null
    items: readonly { key: string; icon: React.ReactNode; label: string }[]
    onExport: (key: string) => void
  }
  /** 编辑态（设计器顶掉了预览体）：这一栏只剩**全屏 + 退出设计**。
   *  其余按钮（版本历史、分享、导出、关闭）点下去都落在一份看不见的内容上，留着只会误导——
   *  要关掉整个预览面板，先退出设计。全屏留着是因为它作用在**整个预览区**上，与谁顶掉预览体无关。 */
  designing?: boolean
  onExitEdit?: () => void
  /** **i 族画布的编辑态**：这一栏多两颗「撤销 / 重做」，并把缩放那一组的去向从
   *  `handle`（编辑态里是空的 —— `PreviewToolHandle` 只有 iframe 预览那个组件绑得上）
   *  改成编辑器自己。
   *
   *  ⚠️ 撤销/重做原先**只有快捷键**、界面上一个入口都没有 —— 看不见的能力等于没做，
   *  何况这是画布上最常用的那一下。
   *  ⚠️ **适配那两颗编辑态也要**（用户口径 2026-10-08：「编辑模式顶部工具条也要有自适应页面和宽度
   *  按钮」）：编辑态的适配由 `useICanvasDoc` 自己算 `.ice-viewport`。原先它们算的是 iframe 那个
   *  视口，编辑态里点了没反应，所以当时是**收起来**的 —— 现在两边各算各的，都留着。
   */
  /** **编辑态那一格**（iCook 递的是撤销/重做 + 缩放；报表只有撤销/重做 —— 那张纸不吃缩放，
   *  所以那几个 zoom 字段可选，见 `PreviewEditorHandle`）。 */
  editor?: PreviewEditorHandle
}) {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const fit = state?.fit
  const page = state?.page ?? 1
  const total = state?.total
  // `canvas` = iCook 画布文档（`.ick`）：适配 + 缩放。
  // 它走的一栏与 pdf/image/text 一样，但**没有翻页**——画布是一整份可滚的文档，不是分页件。
  const hasFit = mode === 'pdf' || mode === 'image' || mode === 'text' || mode === 'canvas'
  const hasZoom = mode === 'office' || mode === 'pdf' || mode === 'image' || mode === 'text' || mode === 'canvas'

  if (designing) {
    return (
      <div className="preview-toolbar">
        {/* 文案是「退出设计」不是「退出编辑」（2026-09-26 用户）：进的是**设计器**，退的自然也是它；
            这一栏里没有第二种「编辑」可退，留着那个词只会让人以为退出去会回到某个可编辑的表格。
            走**主色**（用户同一句：「同时改成主色」）：普通态那一栏的口子是同一颗主色按钮
            （见下面那颗「设计…」），两态之间它不消失、只换文案——进出设计器时眼睛不用重新找。
            **排在全屏前面**（用户下一句：「全屏按钮放到退出设计右边」）：与普通态一个排法——
            带文案的主色按钮打头、图标跟在后头，两态的读法一致。
            **带图标**（用户再一句：「退出设计也添加图标」）：这颗按钮进设计器时是「设计报表」那颗
            （锤子），出来时是这一颗——「返回」那个回勾箭头是全仓「返回上一处」既有那一枚
            （见 `AuthPage` 的「返回首页」），别另挑一枚与它抢读法。 */}
        <Button size="small" type="primary" icon={<RollbackOutlined />} onClick={onExitEdit}>
          {t('preview.exitEdit', { defaultValue: '退出设计' })}
        </Button>
        <PreviewFullscreenButton targetRef={fullscreenTarget} />
      </div>
    )
  }

  return (
    <div className="preview-toolbar">
      {onDesign && (
        <>
          {/* 带文案、走 primary：它是这一栏里唯一「把人带进另一个界面」的动作，
              埋在几颗图标里没人看得见（用户点不到入口 = 等于没做这个功能）。
              **排在这一栏的最前**（2026-09-26 用户：「不要夹在其它按钮中间」）：这栏从左到右是
              「视图控件（适配/缩放/翻页）→ 几颗图标动作 → 全屏 → 关闭」，它原先夹在分享与导出
              两颗图标中间，既不是视图控件、也不像那一串图标动作，被人问「这按钮怎么杵在这儿」。
              挪到头上当这一栏的引子，分隔线跟着从它前面挪到它后面（哪一头挨着别的按钮，线就长在
              哪一头；右端那颗关闭恒在末尾，所以只有这一头可选）。
              **文案由调用方给**（`designLabel`）：报表说「设计报表」、文档说「设计文档」——
              按钮在这一栏里的位置与外观是同一件事（所以留一份），而它叫什么名字是**各族自己的话**
              （所以各族各自传）。不传时退回报表那句（这颗按钮诞生时的原话），
              老调用方一个都不用改。 */}
          <Button size="small" type="primary" icon={<BuildOutlined />} onClick={onDesign}>
            {designLabel ?? t('ai.report.design.menu')}
          </Button>
          <Divider type="vertical" />
        </>
      )}
      {editor && (
        <>
          <Tooltip title={t('icanvas.undoHint', { defaultValue: '撤销（Ctrl+Z）' })}>
            <Button
              size="small"
              disabled={!editor.canUndo}
              aria-label={t('icanvas.undo', { defaultValue: '撤销' })}
              icon={<UndoOutlined />}
              onClick={editor.undo}
            />
          </Tooltip>
          <Tooltip title={t('icanvas.redoHint', { defaultValue: '重做（Ctrl+Shift+Z）' })}>
            <Button
              size="small"
              disabled={!editor.canRedo}
              aria-label={t('icanvas.redo', { defaultValue: '重做' })}
              icon={<RedoOutlined />}
              onClick={editor.redo}
            />
          </Tooltip>
          {/* **一键整理**（用户口径 2026-10-17）。**带字**（「新加的入口必须带字」）：
              它是一整份文档的批量动作，光画一个图标没人知道那是什么；工具提示再说一遍
              它具体做什么（文字/表格两端撑满、图片一行一个），免得点下去之前不知道会发生什么。
              只有宿主给了 `tidy` 才画（iCook 编辑态给；报表设计器不给）。 */}
          {editor.tidy ? (
            <Tooltip
              title={t('icanvas.tidyHint', {
                defaultValue: '一键整理：文字与表格两端撑满并适应内容、图片一行一个',
              })}
            >
              <Button
                size="small"
                aria-label={t('icanvas.tidy', { defaultValue: '整理' })}
                icon={<MenuOutlined />}
                onClick={editor.tidy}
              >
                {t('icanvas.tidy', { defaultValue: '整理' })}
              </Button>
            </Tooltip>
          ) : null}
          {/* **识别后的两键**（用户口径 2026-10-18：「解决人工排版，提效」）：清理空文本框 /
              字号按扫描件还原。与「整理」同一条规矩 —— 入口带字、工具提示说清做什么；
              宿主没给就不画（报表设计器不给）。 */}
          {editor.cleanup ? (
            <Tooltip
              title={t('icanvas.cleanupHint', {
                defaultValue: '删除空文本框（识别留下的空块仍占着排版位置）',
              })}
            >
              <Button
                size="small"
                aria-label={t('icanvas.cleanup', { defaultValue: '清理' })}
                icon={<ClearOutlined />}
                onClick={() => {
                  if (!editor.cleanup?.()) message.info(t('icanvas.cleanupNone', { defaultValue: '没有空文本框' }))
                }}
              >
                {t('icanvas.cleanup', { defaultValue: '清理' })}
              </Button>
            </Tooltip>
          ) : null}
          {editor.restoreFonts ? (
            <Tooltip
              title={t('icanvas.fontRestoreHint', {
                defaultValue: '按扫描件比例还原识别字号；手工改过的字号不动',
              })}
            >
              <Button
                size="small"
                aria-label={t('icanvas.fontRestore', { defaultValue: '字号' })}
                icon={<FontSizeOutlined />}
                onClick={() => {
                  if (!editor.restoreFonts?.())
                    message.info(t('icanvas.fontRestoreNone', { defaultValue: '字号已经合适，没有改动' }))
                }}
              >
                {t('icanvas.fontRestore', { defaultValue: '字号' })}
              </Button>
            </Tooltip>
          ) : null}
          {editor.mergeLines ? (
            <Tooltip
              title={t('icanvas.mergeAllHint', {
                defaultValue: '一键合并全文的识别断行（题号、选项、空行不合并）',
              })}
            >
              <Button
                size="small"
                aria-label={t('icanvas.mergeAll', { defaultValue: '断行' })}
                icon={<MergeCellsOutlined />}
                onClick={() => {
                  if (!editor.mergeLines?.())
                    message.info(t('icanvas.mergeLinesNone', { defaultValue: '没有可合并的断行' }))
                }}
              >
                {t('icanvas.mergeAll', { defaultValue: '断行' })}
              </Button>
            </Tooltip>
          ) : null}
          <Divider type="vertical" />
        </>
      )}
      {hasFit && (
        <>
          <Tooltip title={t('preview.fitPage')}>
            <Button
              size="small"
              type={(editor?.fit ?? fit) === 'page' ? 'primary' : 'default'}
              aria-label={t('preview.fitPage')}
              icon={<BorderOutlined />}
              onClick={() => (editor?.fitPage ? editor.fitPage() : handle?.current?.fitPage?.())}
            />
          </Tooltip>
          <Tooltip title={t('preview.fitWidth')}>
            <Button
              size="small"
              type={(editor?.fit ?? fit) === 'width' ? 'primary' : 'default'}
              aria-label={t('preview.fitWidth')}
              icon={<ColumnWidthOutlined />}
              onClick={() => (editor?.fitWidth ? editor.fitWidth() : handle?.current?.fitWidth?.())}
            />
          </Tooltip>
          <Divider type="vertical" />
        </>
      )}
      {hasZoom && (
        <>
          <Tooltip title={t('preview.zoomOut')}>
            <Button
              size="small"
              aria-label={t('preview.zoomOut')}
              icon={<MinusOutlined />}
              onClick={() => (editor?.zoomOut ? editor.zoomOut() : handle?.current?.zoomOut())}
            />
          </Tooltip>
          <Typography.Text className="preview-toolbar-pct">{editor?.zoomPct ?? state?.zoomPct ?? 100}%</Typography.Text>
          <Tooltip title={t('preview.zoomIn')}>
            <Button
              size="small"
              aria-label={t('preview.zoomIn')}
              icon={<PlusOutlined />}
              onClick={() => (editor?.zoomIn ? editor.zoomIn() : handle?.current?.zoomIn())}
            />
          </Tooltip>
          <Button size="small" onClick={() => (editor?.resetZoom ? editor.resetZoom() : handle?.current?.resetZoom())}>
            {t('preview.resetZoom')}
          </Button>
          <Divider type="vertical" />
        </>
      )}
      {mode === 'pdf' && (
        <>
          <Tooltip title={t('preview.prevPage')}>
            <Button size="small" disabled={page <= 1} aria-label={t('preview.prevPage')} icon={<LeftOutlined />} onClick={() => handle?.current?.prevPage?.()} />
          </Tooltip>
          <Typography.Text className="preview-toolbar-page">{total ? `${page} / ${total}` : '…'}</Typography.Text>
          <Tooltip title={t('preview.nextPage')}>
            <Button size="small" disabled={!total || page >= total} aria-label={t('preview.nextPage')} icon={<RightOutlined />} onClick={() => handle?.current?.nextPage?.()} />
          </Tooltip>
          <Divider type="vertical" />
        </>
      )}
      {onVersionHistory && (
        <Tooltip title={t('preview.version.title')}>
          <Button size="small" aria-label={t('preview.version.title')} icon={<HistoryOutlined />} onClick={onVersionHistory} />
        </Tooltip>
      )}
      {onShare && (
        <Tooltip title={shareDisabled ? t('preview.share.xlsxOnly') : t('preview.share.title')}>
          <Button size="small" aria-label={t('preview.share.title')} icon={<ShareAltOutlined />} onClick={onShare} disabled={shareDisabled} />
        </Tooltip>
      )}
      {reportExport && (
        <Tooltip title={t('preview.export')}>
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            menu={{
              // **摊开一份**：`items` 收的是 `readonly`（调用方那份表是模块级常量，本来就不该被改），
              // 而 antd 要的是可变数组。
              items: [...reportExport.items],
              onClick: ({ key }) => reportExport.onExport(key),
            }}
          >
            <Button
              size="small"
              aria-label={t('preview.export')}
              icon={<DownloadOutlined />}
              loading={!!reportExport.busy}
              disabled={!!reportExport.busy}
            />
          </Dropdown>
        </Tooltip>
      )}
      <PreviewFullscreenButton targetRef={fullscreenTarget} />
      <Tooltip title={t('ai.common.close')}>
        <Button size="small" aria-label={t('ai.common.close')} icon={<CloseOutlined />} onClick={onClose} />
      </Tooltip>
    </div>
  )
}
