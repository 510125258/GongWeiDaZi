# 架构 / Architecture

[English](ARCHITECTURE.en.md) | **简体中文**

本文说明工位搭子的整体结构、关键数据流、运行时布局与安全边界。设计取舍见
[DESIGN.zh.md](DESIGN.zh.md)；环境与命令见 [DEVELOPMENT.zh.md](DEVELOPMENT.zh.md)。

## 1. 总览

![架构图](images/architecture.png)

```mermaid
flowchart TB
  subgraph Renderer["渲染进程（WebView2）"]
    UI[React 18 + Ant Design]
    I18N[i18n 语言包<br/>zh-CN / en-US]
    RUN[agent-runner<br/>回合编排 / 工具执行]
    IPC[client-api / Tauri invoke]
  end

  subgraph Main["Tauri 主进程（Rust）"]
    CMD[命令层<br/>commands.rs]
    DB[(SQLite<br/>client.db)]
    VER[文件版本<br/>file-versions/]
    FS[文件与数据目录<br/>projects-files/]
    SC[Sidecar 管理<br/>启动 / 探活 / 重启 / Job Object]
    DH[DSH 宿主<br/>进程托管 / JSON-RPC / 事件桥]
    PDF[WebView2 PrintToPdf]
  end

  subgraph Local["本机引擎"]
    PY[Python sidecar<br/>office_service]
    LO[LibreOffice 引擎<br/>office-runtime]
    OFF[Microsoft Office / WPS<br/>COM]
    NODE[DSH 运行时<br/>Node 24 + @deepseek-ai/dsh]
  end

  LLM[(用户配置的<br/>OpenAI 兼容接口)]

  UI --> I18N
  UI --> RUN
  RUN --> IPC
  IPC --> CMD
  CMD --> DB
  CMD --> VER
  CMD --> FS
  CMD --> SC
  CMD --> DH
  CMD --> PDF
  SC --> PY
  PY --> LO
  PY --> OFF
  DH --> NODE
  NODE --> LLM
```

**三条边界**

1. **渲染进程**不直接访问文件系统；全部经 Tauri 命令。
2. **Python sidecar** 只处理文件/Office/转换，不持有模型密钥。
3. **DSH 子进程**持有模型 Key（环境变量），通过宿主桥把工具调用交回客户端执行。

## 2. 进程与职责

| 进程 | 语言 | 职责 | 生命周期 |
|---|---|---|---|
| 主进程 | Rust | 窗口、命令、SQLite、文件、版本、sidecar 托管、DSH 托管、PDF | 应用全程 |
| 渲染进程 | React | 页面、交互、i18n、AI 回合编排 | 窗口/页面 |
| Python sidecar | Python 3.14 | Office 处理、格式转换、COM 调用、OCR、报表数据层 | 懒启动，首次用到文件能力时 |
| LibreOffice | 原生 | Office → PDF、旧格式转换 | 由 sidecar / DSH 按需调用 |
| DSH | Node 24 | agent 循环、模型请求、工具调度 | 按会话懒启动，一次一个进程一个会话 |
| Office/WPS | COM | 真实打开文件、读取、就地执行 | 用户打开文件时 |

### 2.1 Rust 命令层

- `commands.rs`：SQLite 通用 CRUD、fs、路径、伴生窗上下文、单实例与退出。
- `sidecar.rs`：Python sidecar 的启动、健康检查、supervisor 自愈、Job Object 防孤儿。
- `dsh.rs` + `dsh-bridge/`：DSH 会话进程、JSON-RPC 组帧、loopback 桥、审批/工具回话。
- `print_pdf.rs` / `web_tools.rs`：用 WebView2 把 HTML 渲染/打印为 PDF 或截图。
- `paths.rs`：随包运行时（Python、LibreOffice、DSH）解析。

### 2.2 Python sidecar

`resources/office-service/office_service`：

- `fileops.py`：227 项工具箱的本地实现（PDF/图片/Office 转换/扫描件识别）。
- `office_com/`：Excel/Word/PPT 与 WPS 的 COM 适配、真实打开、就地执行、快照。
- `datasets.py` / `report_cube.py` / `query_dsl.py`：报表数据层（DuckDB）。
- `__main__.py`：本地 HTTP 服务，只监听 `127.0.0.1`，由 Rust 以随机/固定端口拉起。

### 2.3 DSH 运行时

- 随包 Node 24 + `@deepseek-ai/dsh` + 两个本地插件：
  - `dsh-plugin-host-bridge`：注册客户端工具、转发 token 流、暴露取消/审批。
  - `dsh-plugin-model-tiers`：按内容选择模型档位（视觉/文本）。
- Rust 为每个会话生成 profile/patch（权限、隐私开关、模型路由），启动子进程。
- 模型路由**直连**用户端点：`patch.direct` 只写环境变量名，Key 在子进程环境里。

## 3. AI 回合（主面板）

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as React（AI 面板）
  participant A as RunService（agent-runner）
  participant S as Rust（dsh.rs）
  participant D as DSH 子进程
  participant L as 模型接口
  participant P as 项目树 / 版本

  U->>R: 发送需求
  R->>A: sendDshTurn(text, fileIds)
  A->>A: 备料（inputs/、templates/）
  A->>A: 建 run 记录（SQLite）
  A->>S: dsh_start（launch/session/tools）
  S->>D: spawn + initialize
  A->>S: dsh_prompt
  S->>D: session/prompt
  D->>L: 模型请求（用户端点）
  L-->>D: 流式文本 / 工具调用
  D-->>S: dsh-stream / dsh-frame
  S-->>A: Tauri 事件
  D-->>S: dsh-tool-call（confirm/web_snapshot…）
  S-->>A: 工具调用
  A->>R: confirm 弹窗（可多选/主题画廊）
  U-->>R: 选择
  R-->>A: accept / cancel
  A->>S: dsh_tool_reply
  S->>D: 工具结果
  D-->>S: deliverables/presented
  S-->>A: presented 路径
  A->>P: 收工：落文件、拍版本
  A-->>R: run done（摘要、产出、选择回显）
```

要点：

- **先订阅再启动**：握手阶段就可能来事件。
- **确认挂起**：`confirm` 在桥上等待用户，模型在同一回合内阻塞。
- **交付物由模型点名**：`present` 事件给出 `outputs/...`，收工只落这些；多次 `present` 取并集。
- **版本**：落地前按文件内容比对，变化才写入历史（`file-versions/`），可回滚。
- **一个进程一个会话**：同一会话复用存活进程以保留多轮记忆；进程重建时使用带代次的新会话 id。

## 4. 伴随窗（COM 就地修改）

```mermaid
sequenceDiagram
  participant U as 用户
  participant M as 主窗
  participant W as 伴随窗
  participant S as Rust
  participant P as Python sidecar
  participant O as Office/WPS
  participant V as 版本 / 预览

  U->>M: 用 Excel/WPS 打开项目文件
  M->>S: open_companion_window(engine,path,…)
  S->>W: 显示 + 上下文
  W->>S: get_companion_context
  U->>W: 下达修改要求
  W->>S: dsh_start(entry=companion, tools=read/exec)
  W->>S: dsh_prompt
  S-->>W: 事件
  W->>S: dsh_tool_call(exec_on_open_workbook)
  W->>P: realExecOnOpenFile(code)
  P->>O: COM 在当前实例执行
  W->>V: 执行前快照 / 执行后收尾
  W->>M: companion-file-changed
  M->>M: 预览重新加载
```

- 伴随窗**不拷贝文件**：读写的就是用户当前打开的那一份。
- 每次执行前 `snapshotBeforeExec`，有变化才 `finalizeSnapshot` 并通知主窗刷新。
- 模型没写 `.Save()` 时，客户端按「像修改的调用」补一次保存，保证磁盘与历史一致。

## 5. 数据模型

SQLite（`<data_dir>/client.db`，WAL）：

| 表 | 内容 |
|---|---|
| `projects` | 项目、分组树、文件清单（`data` 为 JSON） |
| `files` | 项目文件行（路径、大小、来源、分组） |
| `runs` | 一次 AI 回合：状态、输入、产出、轨迹、确认/审批、错误码 |
| `conversations` | 主面板会话与消息 |
| `companion-conversations` | 伴随窗按文件路径保存的对话 |
| `file-versions` | 每个文件的版本时间线（快照文件另存 `file-versions/<id>/`） |

磁盘布局：

```text
<data_dir>/
  client.db
  projects-files/<projectId>/<group>/<file>
  file-versions/<fileId>/<versionId>-<name>
  agent-work/gongweidazi-agent/<session>/   # 会话工作区（每轮清空）
  dsh-home/                                 # DSH profile、会话、技能、日志
  office-share/                             # sidecar 暂存
  backup-before-restore-*/                  # 换机恢复前的备份
```

## 6. 随包运行时

构建期由脚本下载/生成，**不入库**：

| 目录 | 内容 | 脚本 |
|---|---|---|
| `resources/bin/python-win-x64` | CPython 3.14 + requirements | `office-service/scripts/setup-windows-runtime.mjs` |
| `resources/office-runtime` | Node + LibreOffice Kit | `resources/scripts/setup-office-runtime.mjs` |
| `resources/dsh` | Node 24 + @deepseek-ai/dsh + 插件产物 | `resources/scripts/setup-dsh-runtime.mjs` |
| `office_service/models` | OCR / 表格 ONNX 模型 | `resources/scripts/setup-table-models.mjs` |

## 7. 安全边界

- **密钥**：只存在 WebView `localStorage` 与 DSH 子进程环境变量；patch 文件只写变量名。
- **DSH 沙箱**：`workspace-write`，写边界是会话工作区；提权走审批弹窗（一次批准，任务内有效）。
- **sidecar**：只监听 loopback；路径校验在工作区/允许目录内。
- **无网络默认行为**：工具箱与本地处理不联网；只有 AI 请求与明确标注联网的工具会访问网络。
- **无遥测**。

## 8. 扩展点

- **新增客户端工具**：`dsh-client-tools.ts` 加 schema，`agent-runner.sendDshTurn` 的 `executeTool`
  或 `executeWebTool` 加执行；伴随窗工具在 `CompanionPage` 的 `companionExec`。
- **新增工具箱操作**：`fileops.py` 实现 → `packages/shared/src/tools.ts` 登记名称/参数 → i18n 补
  `tools.tool.<id>.name/desc`（两种语言）。
- **新增 UI 文案**：两个语言包同时加键（`zh-CN.json` / `en-US.json`），组件用 `t()` / `tr()`。
- **新增随包运行时**：放 `resources/`，在 `paths.rs` 解析，写入 `tauri.conf.json` 的 resources。
