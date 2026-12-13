import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, ConfigProvider, Empty, Segmented, Tabs } from 'antd'
import { EditOutlined, FileWordOutlined } from '@ant-design/icons'
import {
  I_CANVAS_KINDS_DEF,
  isICanvasKind,
  type ProjectFileItem,
  type ProjectGroup,
} from '@gongweidazi/shared'
import type { RunRecord } from '@gongweidazi/local-api'
import { CanvasExportMenu, CanvasPaperSection, CanvasPropsSection } from './ICanvasEditSections'
/* 「现在正在就地编辑哪一件」—— 文本工具整排搬到右栏之后（2026-10-10），双击进编辑态也要
   自动把右栏切到「设置」那一档，判据就在这根线上（见下面那颗 effect）。 */
import { useRichElId } from '../lib/i-canvas-rich-tools'
import { ICanvasPalette } from './ICanvasPalette'
import { CanvasAiCard } from './CanvasAiCard'
import type { ICanvasEdit } from '../lib/use-i-canvas-doc'

interface Props {
  projectId: string
  /** 当前打开的那份 iCook 文件（`.ick`） */
  file: ProjectFileItem
  /** 树里看得见的那份文件表（AI 小卡片用） */
  projectFiles: ProjectFileItem[]
  /** 项目分组（底部那张 AI 小卡片里要用：产出落进哪个会话名文件夹由它算） */
  projectGroups: ProjectGroup[]
  /** 画布被重写之后叫一声，让预览区重读盘上的字节 */
  onConverted: () => void
  /** AI 那一轮收工：刷新左侧树（产出可能是新文件/新分组） */
  onFilesChanged: () => void
  /** 点 AI 产出那一行的文件：在主工作区打开它 */
  onOpenFile: (file: ProjectFileItem) => void
  /** 画布文档的**编辑态**（宿主 `useICanvasDoc` 那一份）。没传就是纯识别面板（老行为） */
  canvasEdit?: ICanvasEdit
}

/** i 族画布文档的**右侧配置面板**（文件打开时替掉 AI 面板）。
 *  只做画布编辑：设置 / 组件 / 页面三档 + 底部 AI 小卡片。
 *  云端识图与本地 OCR 已移除；画布内容由模型/AI 或历史文件提供。
 *
 *  样式与 AI 面板共用一套骨架（`.side-panel*`，见 index.css），两栏换岗时观感一致。 */
export function IConfigPanel({ projectId, file, projectFiles, projectGroups, onConverted, onFilesChanged, onOpenFile, canvasEdit }: Props) {
  const { t } = useTranslation()

  const kind = isICanvasKind(file.kind) ? file.kind : undefined
  const def = kind ? I_CANVAS_KINDS_DEF[kind] : undefined

  /** 右栏停在哪一档。**受控**（原来是 `defaultActiveKey="page"` 的非受控写法）——
   *  为的是「选中元素就跳到设置那一档」，见下面那颗 effect。 */
  const [railTab, setRailTab] = useState('page')

  /** 🔴 **选中一件元素 = 要改它 ⇒ 切到「设置」那一档**（用户口径 2026-10-09：「第一个 tab 添加设置，
   *  和 irt 一样选择元素后配置属性」）。
   *  规矩**逐条照抄 `ReportDesigner` 的 `pick`**，三处都不是随手写的：
   *  - 判据是**主选换了没有**（`firstSel !== prevSel`）：换选另一件也切。原先写的是 `!prevSel`
   *    ——只有「从没选到有选」那一跳才切，于是**选着 A 再点 B** 不切：人明明换了一件要改，
   *    右栏却还停在上一档（2026-10-09 用户追加口径：「切换画布的选中项要自动将右侧 tab 导航到
   *    配置页面」）。ctrl 点着**加选**（主选不动）不切：那是攒一组一起改，人可能还在「组件」
   *    那一档一件件挑；
   *  - 撤选中（`selected` 空）**不切回去**：那时这一档显示的是「点一下画布上的元素」，人自己看得见，
   *    把他从别的一档拽走才是打扰；
   *  - 比的是**首选的 id**，不是 `selected` 数组：数组每帧都是新身份，拿它当依赖等于每次渲染都跑。
   */
  const firstSel = canvasEdit?.selected[0] ?? null
  const prevSelRef = useRef<string | null>(null)
  useEffect(() => {
    if (firstSel && firstSel !== prevSelRef.current) setRailTab('setup')
    prevSelRef.current = firstSel
  }, [firstSel])

  /** 🔴 **双击进编辑态 = 要改它 ⇒ 也切到「设置」那一档**（用户口径 2026-10-10：文本工具整排
   *  搬到右栏 ⇒ 双击之后那几块工具必须**看得见**）。
   *  ⚠️ 上面那颗 effect 挡不住这一路：双击的常常是**已经选中的**那一件（`firstSel` 没变），
   *  这时人要是正停在「组件」那一档，双击完右栏还在组件库上 —— 工具等于没出现。
   *  ⚠️ 反过来**不做**：收起编辑框（`richElId` 变 null）**不切回去**。收起之后人下一步未必是
   *  挑组件（多半接着改别的属性），硬把他拽走才是打扰 —— 与上面「撤选中不切回去」同一条。 */
  const richElId = useRichElId()
  useEffect(() => {
    if (richElId) setRailTab('setup')
  }, [richElId])

  if (!def) {
    return (
      <div className="side-panel">
        <div className="side-panel-head">
          <span style={{ fontSize: 14, fontWeight: 600, color: '#1e3a8a' }}>{t('icanvas.panelToggle', { defaultValue: '配置' })}</span>
        </div>
        <div className="side-panel-body">
          <div className="side-panel-card">
            <Empty description={t('icanvas.notCanvas', { defaultValue: '这份文件不是画布文档' })} />
          </div>
        </div>
      </div>
    )
  }

  const KindIcon = FileWordOutlined
  const label = t(`icanvas.new.${def.kind}`, { defaultValue: def.label })

  /** 🔴 **编辑态才有那三个 tab**（用户口径：「编辑页面分 tabs，把页面相关设置放到页面 tab 中，
   *  组件放到组件 tab 中；图片上传以及相关配置放到识别 tab 中」）。
   *  预览态先留空白（用户口径：「预览状态先留空白，后续再考虑」）。 */
  const isEditing = canvasEdit?.mode === 'edit'

  /** 读不出模型（旧版转出来的只读画布）：给一条只读提示。 */
  const noModel = (
    <Alert
      type="info"
      showIcon
      message={t('icanvas.noModel', { defaultValue: '这份文件没有可编辑的模型' })}
      description={t('icanvas.noModelHint', {
        defaultValue: '它是旧版转出来的只读画布。',
      })}
    />
  )

  /** 四个 tab。**设置**=选中那件元素的属性（与 `ReportDesigner` 的「配置」同一读法）；
   *  **组件**=组件库（往里加）；**转换**=从图片重来一遍；**页面**=版式那一套（纸张/边距/分栏/页眉页脚）。
   *
   *  🔴 2026-10-09 用户口径：「第一个 tab 添加设置，和 irt 一样选择元素后配置属性，另外把组件列表
   *  改成组件，识别转换改成转换，页面设置改成页面」——
   *  「设置」那一档**是从「组件列表」里拆出来的**：原来 `CanvasElLibrarySection`（往里加）与
   *  `CanvasPropsSection`（改选中的那件）挤在同一个 tab 里，一个说的是「加什么」、一个说的是
   *  「改哪件」，选中一件元素还得先滚过整个组件库才够得着属性 —— 与 irt 那边
   *  「选中元件后配置要单独 tab，不要污染别的 tab」是同一条口径。
   *
   *  ⚠️ **「页面」排在最后**（用户口径 2026-10-08：「页面设置 tab 放最后一个」）——
   *  落地顺序就是这个数组的顺序。
   *  ⚠️ 打开时仍落在 `page` 上（`railTab` 的初值）：从别处打开一份画布，十有八九是来看版式的；
   *  而「设置」那一档空着的时候只有一句「点一下画布上的元素」，拿它当首屏等于先给一屏空的。 */
  const tabs = [
    {
      key: 'setup',
      label: t('icanvas.tab.setup', { defaultValue: '设置' }),
      children: <div className="pf-scroll">{canvasEdit?.model ? <CanvasPropsSection edit={canvasEdit} /> : noModel}</div>,
    },
    {
      key: 'els',
      label: t('icanvas.tab.els', { defaultValue: '组件' }),
      /* 🔴 **这一档里没有 `.pf-scroll`**（用户口径 2026-10-09：「ick组件改成和irt一样的」）：
         `ICanvasPalette` 用的那份 `TilePalette` **自己就是滚动区**（滚动条要顶两头，与 irt 那一档
         逐字相同）。外面再套一层 `.pf-scroll` 的话就是两个滚动区套着，而屏幕上只表现为
         「这一档滚不动」——里面那个永远滚不到底，也没有第二条滚动条可拉。
         内边距因此改由 `ICanvasPalette` 的 `style` 给（与另外三档给的一样：左 0、右 12 ——
         左边那 12 由卡片自己给，见 `.side-panel-card-fill`）。 */
      children: canvasEdit?.model ? (
        <ICanvasPalette edit={canvasEdit} style={{ overflowY: 'auto', padding: '12px 12px 12px 0' }} />
      ) : (
        <div className="pf-scroll">{noModel}</div>
      ),
    },
    {
      key: 'page',
      label: t('icanvas.tab.page', { defaultValue: '页面' }),
      children: <div className="pf-scroll">{canvasEdit?.model ? <CanvasPaperSection edit={canvasEdit} /> : noModel}</div>,
    },
  ]

  /** `canvasEdit` 这个对象**每次编辑都换身份**（hook 里那份 `useMemo` 依赖 `model`）——
   *  回调里要用它、又不希望回调跟着换身份时就过这个 ref（与 `flush`/`reload` 那两处配套）。 */
  const canvasEditRef = useRef(canvasEdit)
  canvasEditRef.current = canvasEdit

  /** 收工：产出已经落回这份文件 ⇒ 让编辑态重读、预览区重拉。
   *  ⚠️ **必须 `useCallback`**：内联箭头每次都换身份，会把 AI 面板里
   *  `startPolling → loadSession → 挑会话那个 effect` 一路打穿 ⇒ 卡片一直重载。 */
  const onAiOutputs = useCallback(
    (run: RunRecord) => {
      // 🔴 **只有这一轮真的写到盘上才重读**：跑完无条件 `reload` 的话，用户正在打字、
      //    还没过 600ms 防抖的那一版会被盘上那份盖掉（而屏幕上只是「字没了」，不报错）。
      const touched =
        (run.outputFiles?.length ?? 0) > 0 || (run.updatedFileIds?.length ?? 0) > 0 || (run.landedRelPaths?.length ?? 0) > 0
      if (!touched) return
      canvasEditRef.current?.reload()
      onConverted()
    },
    [onConverted],
  )
  /** 底部那张 **AI 小卡片**（用户口径：「底部和 AI 面板那样添加一个小卡片，支持通过 AI 对话
   *  来创建或修改内容」）。两种模式都在（预览态也一样能改内容）。
   *  ⚠️ 两道时序：开跑前 `flush`（画布是 600ms 防抖存盘，不冲下去模型读到旧版）、
   *  收工后 `reload`（编辑态拿的是内存里那份模型，不重读屏幕上还是老样子）。 */
  const aiCard = canvasEdit ? (
    <CanvasAiCard
      projectId={projectId}
      file={file}
      projectFiles={projectFiles}
      projectGroups={projectGroups}
      beforeSend={canvasEdit.flush}
      preview={!isEditing}
      /* 预览态那颗牌子也是「进入编辑」——与上面右栏那颗**并排站着、得一个样** */
      onEnterEdit={() => canvasEdit.setMode('edit')}
      onOutputs={onAiOutputs}
      onOpenFile={onOpenFile}
      onFilesChanged={onFilesChanged}
    />
  ) : null

  return (
    <div className="side-panel">
      {/* 头卡片：与 AI 面板同一套骨架（左=图标+名字、中=预览/编辑、右=导出） */}
      <div className="side-panel-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <KindIcon style={{ color: '#1677ff' }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: '#1e3a8a' }}>{label}</span>
        </div>
        {/* **编辑 | 预览**摆在头卡片**正中间**（用户口径：「预览/编辑还要是居中」）——
            它是这一栏的「现在在看什么」，独立一格比挤在右边的按钮堆里更清楚。
            预览走沙箱 iframe（最终交出去的样子），编辑走 React 画布（能选中/拖动）。
            `seg-primary` = 选中那一格染主色（用户口径 2026-10-09：「预览/编辑这两选中态要主色」）——
            样式那一条在 `index.css`，**报表那栏那颗挂的是同一个类**，两处要一起改。 */}
        <Segmented
          className="seg-primary"
          size="small"
          value={canvasEdit?.mode ?? 'preview'}
          onChange={(v) => canvasEdit?.setMode(v as 'edit' | 'preview')}
          options={[
            { value: 'preview', label: t('icanvas.mode.preview', { defaultValue: '预览' }) },
            { value: 'edit', label: t('icanvas.mode.edit', { defaultValue: '编辑' }) },
          ]}
        />
        {/* **导出**在最右（用户口径：「导出功能放到顶部栏，就是预览/编辑的右侧使用下拉选择的方式，
            删除当前的类型」）—— 这个位置原来是一颗写着类型的蓝标签，
            而「这是哪一型」左边那颗图标与名字已经说过了。 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{canvasEdit ? <CanvasExportMenu edit={canvasEdit} file={file} /> : null}</div>
      </div>

      <div className="side-panel-body">
        {/* **下面只摆一张卡片**（撑满剩余高度），不拆成两张各自独立的白卡片：
            与 AI 面板的正文卡片同一读法——头卡片说的是「这是哪份文件」，下面那一整块才是「在这儿做什么」。
            用户口径 2026-10-07：「右侧配置面板下面要在（同一）个面板内」。 */}
        <div className="side-panel-card side-panel-card-fill" style={{ overflow: 'hidden', position: 'relative' }}>
          {/* 🔴 **预览态 = 把编辑那套置为不可用**（用户口径：「预览模式只把编辑状态置为不可用就行」）：
              三个 tab 照样在（能翻着看这份卷子是怎么设的），只是里面的控件全禁用 ——
              不再像上一版那样把正文整块留空白。
              ⚠️ `componentDisabled` 管的是 **antd 那批控件**；富文本格不是 antd 的，
                  它的只读由 `HFRichField` 自己那份 `editable` 管（见 `CanvasPaperSection`）。 */}
          <ConfigProvider componentDisabled={!isEditing}>
            {/* **标签居中**（用户口径 2026-10-09：「ick/irt 两个 tabs 都居中」）：另一处是报表设计器
                的右栏——两栏共用 `.side-tabs`，要居中就一起居中。
                用 antd 的 `centered`，别在这边手写 `justify-content`：它自己带溢出守卫。 */}
            {/* ⚠️ **受控**（`activeKey` + `onChange`）：选中元素要能自己跳到「设置」那一档，
                非受控的 `defaultActiveKey` 只在挂载那一次说了算。 */}
            <Tabs className="side-tabs" size="small" centered activeKey={railTab} onChange={setRailTab} items={tabs} />
          </ConfigProvider>
          {/* 🔴 **预览态盖一层遮罩**（用户口径：「预览状态右侧显示一个正在预览 mask」）：
              控件为什么点不动、这份东西是只读的，而这颗牌子就是**回编辑态的入口**
              （用户口径 2026-10-09：「把正在预览改成进入编辑，点击后切到编辑状态」）。
              ⚠️ 遮罩现在是**挡事件**的（见 `index.css` 那条）：预览时鼠标 hover 到底下那些
              看不见的控件上会弹 tooltip，挡掉这一层是那件事的正解。 */}
          {!isEditing ? (
            <div className="pf-preview-mask">
              <button type="button" className="pf-preview-tag" onClick={() => canvasEdit?.setMode('edit')}>
                <EditOutlined />
                {t('icanvas.mode.enterEdit', { defaultValue: '进入编辑' })}
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {aiCard}
    </div>
  )
}
