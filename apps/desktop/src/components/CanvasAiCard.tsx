/** 画布右栏**底部那张 AI 小卡片**：跟这份画布直接说话，让 AI 创建或修改内容。
 *
 *  用户口径：「底部和 AI 面板那样添加一个小卡片，支持通过 AI 对话来创建或修改内容」。
 *
 *  ## 它是**同一个** AI 面板，不是抄一份
 *
 *  🔴 这里挂的是 `<AIEditorPanel mini />` —— **同一套会话、run、审批弹窗、取消、计费闸、轮询**。
 *  抄一份小卡片的下场是这个仓吃过的老账：两处入口两套逻辑各自漂，用户报的是「面板不见了」
 *  而两边都不报错（见 [[one-entry-one-editor]]）。`mini` 只做三件事：藏掉会话栏、藏掉文件卡、
 *  只画最近几条消息。
 *
 *  ## 输入文件是**钉死**的
 *
 *  卡片只管「这份画布」，所以 `selectedFiles` 恒等于当前打开的这一份 —— 会话里存的那份勾选
 *  （`aiSelectedFileIds`）在这里**不恢复**（`onSessionChange` 是空的）。产出按既有的
 *  「产出默认改原件」落回这份文件（写前自动拍版本快照，可回退）。
 *
 *  ## 两道时序配合（缺一个就丢东西）
 *
 *  1. **开跑前 `flush`**：画布那边是 600ms 防抖存盘，不冲下去的话模型读到的是**旧版**，
 *     改完再写回来 —— 用户刚敲的字没了，而且两边都不报错。
 *  2. **收工后 `reload`**：模型把文件重写了，而编辑态拿的是**内存里那份模型**，
 *     不重读的话屏幕上还是老样子（症状与「AI 什么都没干」一模一样）。 */

import type { ProjectFileItem, ProjectGroup } from '@gongweidazi/shared';
import type { RunRecord } from '@gongweidazi/local-api';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { App, Button, Popconfirm, Tooltip } from 'antd';
import { ClearOutlined, EditOutlined, EyeOutlined, RobotOutlined } from '@ant-design/icons';
import { AIEditorPanel, type AIEditorPanelHandle } from './AIEditorPanel';

/** 小卡片里那几个回调**恒为空转**（文件卡在 mini 里整段收起来了）。
 *  ⚠️ 写成**模块级常量**：写成内联箭头的话每次渲染都是新身份，会把 AI 面板里那几个
 *  `useCallback` 一路打穿（`startPolling` → `loadSession` → 「挑会话」那个 effect），
 *  症状就是**底部那张卡的对话一闪一闪**（用户口径：「不要一直刷新」）。 */
const NOOP = () => {};
const NOOP_IDS = (_ids: string[]) => {};
const NOOP_ID = (_id: string) => {};

export function CanvasAiCard({
  projectId,
  file,
  projectFiles,
  projectGroups,
  beforeSend,
  onOutputs,
  onOpenFile,
  onFilesChanged,
  preview = false,
  onEnterEdit,
  labels,
  contextOf,
  extraInputs,
}: {
  projectId: string;
  /** 当前打开的那份画布 —— 卡片的输入文件恒等于它 */
  file: ProjectFileItem;
  projectFiles: ProjectFileItem[];
  projectGroups: ProjectGroup[];
  /** 开跑前先把画布没落盘的改动冲下去（`ICanvasEdit.flush`） */
  beforeSend: () => Promise<void>;
  /** 收工：产出已经落回这份文件 ⇒ 让编辑态重读、预览区重拉 */
  onOutputs: (run: RunRecord) => void;
  onOpenFile: (file: ProjectFileItem) => void;
  onFilesChanged: () => void;
  /** **这张卡上那三句文案**（可选）：默认是 iCook 那几句（`icanvas.ai.*`）。
   *  报表设计器挂的是**同一个组件**，但它说的东西不是「画布/加题/换纸」——
   *  那几句得能换，否则屏幕上是一句错话。见 `ReportDesigner` 那边传的那三条键。 */
  labels?: { sessionSuffix?: string; empty?: string; placeholder?: string }
  /** **预览态**（用户口径：「底部 AI 面板同理」）：与右栏那张卡一样，盖一层不透明的遮罩。
   *  ⚠️ 这一层**要挡住事件**：AI 面板里那堆控件不是 antd 的「置灰」那套，不挡的话会在看不见的
   *  地方被点到、被输入（`.pf-preview-mask` 自带 `pointer-events: auto`，见 index.css）。 */
  preview?: boolean;
  /** 预览态那颗牌子的点击落点（回编辑态）。**传了它牌子就是按钮，不传仍是纯牌子**。
   *  🔴 两个调用方都传（ick 的 `IConfigPanel` / 报表的 `ReportDesigner`）：同一屏上这两颗牌子
   *  是上下并排站着的（右栏一颗、这张卡一颗），**长一个样却一颗能按一颗按不动**，正是这一仓
   *  最忌讳的那种「点了没反应」的按钮（用户口径 2026-10-09：「两个一样的」）。 */
  onEnterEdit?: () => void;
  /** **每一轮附加给模型的上下文**（报表设计器传「定义摘要」；画布那份自足，不传）。
   *  与 `AIEditorPanel.contextOf` 同一条：不进气泡、只进发给模型的 text。 */
  contextOf?: () => string | Promise<string>;
  /** **工作区附加文件**（报表定义 `.json` 走这条：备料进 `inputs/`、收工原地写回）。
   *  画布不传（`.ick` 本身就是源）。 */
  extraInputs?: { name: string; path: string }[];
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  /** 面板句柄：清空聊天记录那颗按钮要用（逻辑在面板里，见 `AIEditorPanelHandle`） */
  const panelRef = useRef<AIEditorPanelHandle>(null);
  /** 🔴 **这份文件自己那条对话**（钉住名字，跨次打开续着）：
   *  不钉的话小卡片会挂到「最近那条会话」上 —— 用户正在 AI 面板里忙别的事时，
   *  卡片上那几行迷你记录全是别的话题，而他的主对话里又混进一堆画布改稿的指令。 */
  const sessionName = `${file.name} · ${labels?.sessionSuffix ?? t('icanvas.ai.sessionSuffix', { defaultValue: '画布助手' })}`;
  return (
    <div className="canvas-ai-card">
      {/* **标题栏**：就写「AI」（用户口径：「AI 标题就写 AI，不要其它的」）。
          底下那条会话仍然叫 `<文件名> · 画布助手`（它是给会话列表看的，不上这行）。
          右侧那颗是**清空聊天记录**（用户口径 2026-10-09：「右侧 AI 小面板标题栏右侧添加清空按钮，
          可以清空聊天记录，要添加二次确认」）—— 二次确认走 `Popconfirm`（仓里危险动作同一套），
          文案说清**清的是这一份的对话**、清完收不回来。 */}
      <div className="canvas-ai-card-h">
        <RobotOutlined style={{ color: '#1677ff' }} />
        <span className="canvas-ai-card-t">AI</span>
        <Popconfirm
          title={t('icanvas.ai.clearConfirm', { defaultValue: '清空这份画布的对话记录？' })}
          description={t('icanvas.ai.clearHint', { defaultValue: '清完收不回来；画布文件本身不受影响。' })}
          okText={t('icanvas.ai.clearOk', { defaultValue: '清空' })}
          cancelText={t('common.cancel', { defaultValue: '取消' })}
          okButtonProps={{ danger: true }}
          onConfirm={() => {
            // 正在生成时面板会拒绝（那一轮的回调还会把消息写回来）—— 这里负责说一句
            if (!panelRef.current?.clearHistory()) {
              message.warning(t('icanvas.ai.clearBusy', { defaultValue: '正在生成，等这一轮结束再清空' }));
            }
          }}
        >
          <Tooltip title={t('icanvas.ai.clear', { defaultValue: '清空聊天记录' })}>
            <Button
              size="small"
              type="text"
              className="canvas-ai-card-clear"
              icon={<ClearOutlined />}
              aria-label={t('icanvas.ai.clear', { defaultValue: '清空聊天记录' })}
              /* 🔴 **带字**（用户口径 2026-10-09：「添加文本」；仓里那条口径是「新能力的入口必须带字」
                 —— 裸图标用户看不见，等于没做这颗按钮）。字要短：「清空」；长的那句在悬停提示里。 */
            >
              {t('icanvas.ai.clearBtn', { defaultValue: '清空' })}
            </Button>
          </Tooltip>
        </Popconfirm>
      </div>
      <AIEditorPanel
        ref={panelRef}
        mini
        miniEmpty={labels?.empty}
        miniPlaceholder={labels?.placeholder}
        sessionName={sessionName}
        projectId={projectId}
        // 输入文件**钉死**成当前这一份（用户口径：「通过 AI 对话来创建或修改内容」）
        selectedFiles={[file]}
        selectedTemplateFiles={[]}
        projectFiles={projectFiles}
        projectGroups={projectGroups}
        // 小卡片里不摆文件卡（`mini` 已经把它收起来了）：这几个回调照着空转，别让界面出现
        // 「点了没反应」的按钮（那正是这一层最容易出的毛病）。⚠️ 用模块级常量，别写内联箭头
        onAddFiles={NOOP_IDS}
        onProcessFilesChange={NOOP_IDS}
        onRemoveProcessFile={NOOP_ID}
        onTemplateFilesChange={NOOP_IDS}
        onSessionChange={NOOP}
        onOpenFile={onOpenFile}
        onFilesChanged={onFilesChanged}
        onRunOutputs={onOutputs}
        beforeSend={beforeSend}
        contextOf={contextOf}
        extraInputs={extraInputs}
      />
      {preview ? (
        <div className="pf-preview-mask">
          {onEnterEdit ? (
            <button type="button" className="pf-preview-tag" onClick={onEnterEdit}>
              <EditOutlined />
              {t('icanvas.mode.enterEdit', { defaultValue: '进入编辑' })}
            </button>
          ) : (
            <span className="pf-preview-tag">
              <EyeOutlined />
              {t('icanvas.mode.previewing', { defaultValue: '正在预览' })}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
