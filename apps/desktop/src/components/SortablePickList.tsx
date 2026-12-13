/** **选中的文件列表（可拖拽排序）**：识别转换那一格用它。
 *
 *  用户口径：「面板中直接显示出选择的文件列表，而且要支持 dnd 拖拽排序，**合并的时候就按顺序进行**，
 *  这样链路比较清晰」—— 所以这一列的**顺序就是页序**，拖一下就能把某一页挪到前面。
 *
 *  dnd-kit 的写法与工具箱那两处同一套（`PointerSensor` + 6px 激活距离 + 只在**抓手**上起拖）：
 *  ⚠️ 整行可拖的话，行里那颗「移除」按钮按下去会被判成拖拽（工具箱那边踩过）。 */

import { useRef } from 'react';
import { Button, Popconfirm, Tooltip } from 'antd';
import { CloseOutlined, HolderOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { CSS } from '@dnd-kit/utilities';
import { useSortable } from '@dnd-kit/sortable';
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable';
import type { ProjectFileItem } from '@gongweidazi/shared';
import { FileKindIcon } from './FileKindIcon';

function Row({
  f,
  index,
  drag,
  onRemove,
  onOpen,
}: {
  f: ProjectFileItem;
  index: number;
  drag?: React.ReactNode;
  onRemove: () => void;
  onOpen?: (f: ProjectFileItem) => void;
}) {
  const { t } = useTranslation();
  return (
    /* **点一行 = 打开预览**（用户口径：「列表点击可以直接的开预览」）——
       挑的时候总要看一眼「这份是不是要的那张」，为此另开一个入口不值当。
       ⚠️ 抓手与 ✕ 各自 `stopPropagation`：点它们不该顺手把预览也打开。 */
    <div className={`pick-row${onOpen ? ' is-openable' : ''}`} onClick={onOpen ? () => onOpen(f) : undefined}>
      {drag ?? <span style={{ width: 14, flexShrink: 0 }} />}
      <span className="pick-row-n">{index + 1}</span>
      <FileKindIcon kind={f.kind} size={14} />
      <span className="pick-row-name" title={f.name}>
        {f.name}
      </span>
      <Tooltip title={t('ai.files.remove', { defaultValue: '移除' })}>
        {/* **移除要二次确认**（用户口径：「删除文件要二次确认」）：这一行的顺序就是页序，
            手一滑就少一页 —— 而且移除之后要重新挑、重新排。 */}
        <Popconfirm
          title={t('icanvas.pick.removeTitle', { defaultValue: '把这份从列表里移除？' })}
          okText={t('ai.common.delete', { defaultValue: '删除' })}
          cancelText={t('ai.common.cancel', { defaultValue: '取消' })}
          onConfirm={onRemove}
        >
          <Button type="text" size="small" icon={<CloseOutlined />} onClick={(e) => e.stopPropagation()} />
        </Popconfirm>
      </Tooltip>
    </div>
  );
}

function SortableRow({
  f,
  index,
  onRemove,
  onOpen,
}: {
  f: ProjectFileItem;
  index: number;
  onRemove: () => void;
  onOpen?: (f: ProjectFileItem) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: f.id });
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : 1,
        position: 'relative',
        zIndex: isDragging ? 2 : undefined,
      }}
    >
      <Row
        f={f}
        index={index}
        onRemove={onRemove}
        onOpen={onOpen}
        drag={
          <span
            {...attributes}
            {...listeners}
            className="pick-row-grip"
            style={{ touchAction: 'none' }}
            /* 抓手只管拖：点它别把预览也带出来 */
            onClick={(e) => e.stopPropagation()}
          >
            <HolderOutlined />
          </span>
        }
      />
    </div>
  );
}

export function SortablePickList({
  files,
  onReorder,
  onRemove,
  onOpen,
}: {
  /** **顺序即页序**（合并按这个顺序来） */
  files: ProjectFileItem[];
  onReorder: (next: string[]) => void;
  onRemove: (id: string) => void;
  /** **点一行打开预览**（不给就只是不可点的一行） */
  onOpen?: (f: ProjectFileItem) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  /** 刚拖完的那一下**不算点击**：浏览器在拖拽结束后照样会补一个 click，
     不挡的话「拖一行到前面」会顺手把预览打开（用户要的是排序，不是打开）。 */
  const justDragged = useRef(false);
  const onDragEnd = (e: DragEndEvent) => {
    justDragged.current = true;
    window.setTimeout(() => {
      justDragged.current = false;
    }, 250);
    const from = String(e.active.id);
    const to = e.over ? String(e.over.id) : '';
    if (!to || from === to) return;
    const i = files.findIndex((f) => f.id === from);
    const j = files.findIndex((f) => f.id === to);
    if (i < 0 || j < 0) return;
    onReorder(arrayMove(files.map((f) => f.id), i, j));
  };
  const openIf = (f: ProjectFileItem) => {
    if (justDragged.current) return;
    onOpen?.(f);
  };
  if (!files.length) return null;
  return (
    <div className="pick-list">
      {files.length > 1 ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={files.map((f) => f.id)} strategy={verticalListSortingStrategy}>
            {files.map((f, i) => (
              <SortableRow key={f.id} f={f} index={i} onRemove={() => onRemove(f.id)} onOpen={onOpen ? openIf : undefined} />
            ))}
          </SortableContext>
        </DndContext>
      ) : (
        files.map((f, i) => <Row key={f.id} f={f} index={i} onRemove={() => onRemove(f.id)} onOpen={onOpen ? openIf : undefined} />)
      )}
    </div>
  );
}
