/**
 * 文件列表里的一行（工具箱左栏「待处理 / 已生成」，以及「添加文件」弹窗里那份待加入清单）。
 *
 * 抽成独立模块是因为**两处都要用**（弹窗里那份列表与主页面是同一副样子）；
 * `active`/`onPreview`/`onSave` 都可省——弹窗那边只用到图标、名字与「移除」。
 */
import { Button, Popconfirm, Tooltip } from 'antd'
import {
  DeleteOutlined, HolderOutlined, SaveOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { CSS } from '@dnd-kit/utilities'
import { useSortable } from '@dnd-kit/sortable'
import { FileKindIcon } from '../../components/FileKindIcon'
import { kindOf } from '../../lib/project-service'

export /** 「待处理」那一列的行：外层包一层 dnd-kit（与 `ProjectsPage` 同一套依赖与写法）。
 *  抓手是行首那颗六点图标——**只有它能起拖**。 */
function SortableFileRow({ id, ...rest }: {
  id: string
  index?: number
  name: string
  active?: boolean
  onPreview?: () => void
  onSave?: () => void
  onRemove?: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        position: 'relative',
        zIndex: isDragging ? 2 : undefined,
      }}
    >
      <FileRow
        {...rest}
        handle={(
          <span
            {...attributes}
            {...listeners}
            onClick={(e) => e.stopPropagation()}
            style={{ cursor: 'grab', opacity: 0.4, display: 'inline-flex', touchAction: 'none' }}
          >
            <HolderOutlined />
          </span>
        )}
      />
    </div>
  )
}

export /** 文件列表里的一行：点一行 → 右栏预览；带 `onRemove` 的那些是「待处理」（可移除）。 */
function FileRow({ name, index, active, onPreview, onSave, onRemove, handle }: {
  name: string
  /** 拖拽抓手（只有「待处理」那一列给）：单独一颗，别让整行都可拖——那样行里的按钮按下去会被判成拖拽 */
  handle?: React.ReactNode
  /** 多份时显示序号——合并按这个顺序、逐份也按这个顺序，不写出来用户不知道 */
  index?: number
  active?: boolean
  onPreview?: () => void
  onSave?: () => void
  onRemove?: () => void
}) {
  const { t } = useTranslation()
  return (
    <div
      onClick={onPreview}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '3px 6px',
        borderRadius: 6,
        cursor: 'pointer',
        background: active ? '#e6f4ff' : 'transparent',
        color: active ? '#1677ff' : 'rgba(0,0,0,.72)',
        fontSize: 12,
      }}
    >
      {handle}
      {/* 图标与目录树**同一支**：同一份文件在哪儿看都是同一个图标、同一个颜色 */}
      <FileKindIcon kind={kindOf(name)} size={14} />
      {index !== undefined && <span style={{ opacity: 0.45 }}>{index}.</span>}
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
      <Tooltip title={t('tools.saveAs', { defaultValue: '另存为' })}>
        <Button
          className="tool-row-act"
          size="small"
          type="text"
          icon={<SaveOutlined />}
          onClick={(e) => { e.stopPropagation(); onSave?.() }}
        />
      </Tooltip>
      {onRemove && (
        // 二次确认：这一下只是**从列表里去掉**，不删盘上的文件——所以文案要说清
        // ⚠️ 中间这个 `<span>` 不能省：`Popconfirm` 里头再套 `Tooltip` 时，rc-trigger 克隆的是
        //    `Tooltip` 这个**组件**，点事件到不了 Popconfirm（真机点下去什么都不弹）。垫一层真
        //    DOM 让点击冒泡上来，两件套就都能用：悬停出 antd 提示、点一下出二次确认。
        <Popconfirm
          title={t('tools.removeConfirm', { defaultValue: '从列表里去掉这份？' })}
          description={t('tools.removeHint', { defaultValue: '只是不再处理它，磁盘上的文件不动' })}
          onConfirm={onRemove}
        >
          <span style={{ display: 'inline-flex' }} onClick={(e) => e.stopPropagation()}>
            <Tooltip title={t('tools.remove', { defaultValue: '删除' })}>
              <Button className="tool-row-act" size="small" type="text" icon={<DeleteOutlined />} />
            </Tooltip>
          </span>
        </Popconfirm>
      )}
    </div>
  )
}
