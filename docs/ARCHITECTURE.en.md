# Architecture

**English** | [简体中文](ARCHITECTURE.zh.md)

This document describes the overall structure, key data flows, runtime layout and security
boundaries of GongWeiDaZi. Design rationale is in [DESIGN.en.md](DESIGN.en.md); environment and
commands are in [DEVELOPMENT.en.md](DEVELOPMENT.en.md).

## 1. Overview

![Architecture](images/architecture.png)

```mermaid
flowchart TB
  subgraph Renderer["Renderer (WebView2)"]
    UI[React 18 + Ant Design]
    I18N[i18n catalogs<br/>zh-CN / en-US]
    RUN[agent-runner<br/>turn orchestration / tool execution]
    IPC[client-api / Tauri invoke]
  end

  subgraph Main["Tauri main process (Rust)"]
    CMD[Command layer<br/>commands.rs]
    DB[(SQLite<br/>client.db)]
    VER[File versions<br/>file-versions/]
    FS[Files & data dir<br/>projects-files/]
    SC[Sidecar manager<br/>start / health / restart / Job Object]
    DH[DSH host<br/>process / JSON-RPC / event bridge]
    PDF[WebView2 PrintToPdf]
  end

  subgraph Local["Local engines"]
    PY[Python sidecar<br/>office_service]
    LO[LibreOffice engine<br/>office-runtime]
    OFF[Microsoft Office / WPS<br/>COM]
    NODE[DSH runtime<br/>Node 24 + @deepseek-ai/dsh]
  end

  LLM[(User's<br/>OpenAI-compatible endpoint)]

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

**Three boundaries**

1. The **renderer** never touches the filesystem directly; everything goes through Tauri commands.
2. The **Python sidecar** handles files/Office/conversion and never holds model credentials.
3. The **DSH child process** holds the model key (environment variable) and delegates tool execution
   back to the client through the host bridge.

## 2. Processes and responsibilities

| Process | Language | Responsibility | Lifetime |
|---|---|---|---|
| Main process | Rust | Windows, commands, SQLite, files, versions, sidecar, DSH, PDF | App lifetime |
| Renderer | React | Pages, interaction, i18n, AI turn orchestration | Window/page |
| Python sidecar | Python 3.14 | Office processing, conversion, COM, OCR, report data layer | Lazy, on first file/office use |
| LibreOffice | Native | Office → PDF, legacy formats | On demand from sidecar/DSH |
| DSH | Node 24 | Agent loop, model requests, tool scheduling | Lazy per session; one process per session |
| Office/WPS | COM | Open the real file, read, execute in place | While the user has the file open |

### 2.1 Rust command layer

- `commands.rs`: SQLite CRUD, fs, paths, companion context, single instance, shutdown.
- `sidecar.rs`: Python sidecar start, health checks, supervisor, Job Object (no orphans).
- `dsh.rs` + `dsh-bridge/`: DSH session process, JSON-RPC framing, loopback bridge, approvals/tool replies.
- `print_pdf.rs` / `web_tools.rs`: render/print HTML with WebView2 to PDF or screenshots.
- `paths.rs`: resolves bundled runtimes (Python, LibreOffice, DSH).

### 2.2 Python sidecar

`resources/office-service/office_service`:

- `fileops.py`: implementations of the 227 toolbox operations (PDF/images/Office/scans).
- `office_com/`: Excel/Word/PPT and WPS COM adapters, real open, execute, snapshot.
- `datasets.py` / `report_cube.py` / `query_dsl.py`: report data layer (DuckDB).
- `__main__.py`: local HTTP service bound to `127.0.0.1`, started by Rust.

### 2.3 DSH runtime

- Bundled Node 24 + `@deepseek-ai/dsh` + two local plugins:
  - `dsh-plugin-host-bridge`: registers client tools, forwards token streams, exposes cancel/approval.
  - `dsh-plugin-model-tiers`: chooses model tier by content (vision/text).
- Rust generates profile/patch per session (permissions, privacy switches, model routes) and spawns the child.
- Model routing is **direct** to the user endpoint: `patch.direct` stores only environment variable
  names; the key lives in the child environment.

## 3. AI turn (main panel)

```mermaid
sequenceDiagram
  participant U as User
  participant R as React (AI panel)
  participant A as RunService (agent-runner)
  participant S as Rust (dsh.rs)
  participant D as DSH child
  participant L as Model endpoint
  participant P as Project tree / versions

  U->>R: Send request
  R->>A: sendDshTurn(text, fileIds)
  A->>A: Stage inputs (inputs/, templates/)
  A->>A: Create run row (SQLite)
  A->>S: dsh_start (launch/session/tools)
  S->>D: spawn + initialize
  A->>S: dsh_prompt
  S->>D: session/prompt
  D->>L: Model request (user endpoint)
  L-->>D: Stream / tool calls
  D-->>S: dsh-stream / dsh-frame
  S-->>A: Tauri events
  D-->>S: dsh-tool-call (confirm/web_snapshot…)
  S-->>A: Tool call
  A->>R: confirm dialog (multi-select / theme gallery)
  U-->>R: Choose
  R-->>A: accept / cancel
  A->>S: dsh_tool_reply
  S->>D: Tool result
  D-->>S: deliverables/presented
  S-->>A: Presented paths
  A->>P: Land files, snapshot versions
  A-->>R: run done (summary, outputs, choices)
```

Key points:

- **Subscribe before start**: events can arrive during the handshake.
- **Confirm suspends**: `confirm` waits on the bridge; the model blocks within the same turn.
- **Deliverables are named by the model**: `present` gives `outputs/...`; only those are landed;
  multiple `present` calls are unioned.
- **Versions**: content is compared before landing; only real changes create history entries.
- **One process per session**: a live process is reused to keep multi-turn memory; a
  generation-suffixed new session id is used when the process is rebuilt.

## 4. Companion window (in-place COM editing)

```mermaid
sequenceDiagram
  participant U as User
  participant M as Main window
  participant W as Companion
  participant S as Rust
  participant P as Python sidecar
  participant O as Office/WPS
  participant V as Versions / preview

  U->>M: Open a project file in Excel/WPS
  M->>S: open_companion_window(engine,path,…)
  S->>W: Show + context
  W->>S: get_companion_context
  U->>W: Ask for a change
  W->>S: dsh_start(entry=companion, tools=read/exec)
  W->>S: dsh_prompt
  S-->>W: Events
  W->>S: dsh_tool_call(exec_on_open_workbook)
  W->>P: realExecOnOpenFile(code)
  P->>O: Run COM in the open instance
  W->>V: Snapshot before / finalize after
  W->>M: companion-file-changed
  M->>M: Reload preview
```

- The companion **does not copy the file**: it reads/writes the one the user has open.
- `snapshotBeforeExec` before every execution; on change, `finalizeSnapshot` and notify the main window.
- If the model forgets `.Save()`, the client saves once for mutating-looking calls so disk and history
  stay consistent.

## 5. Data model

SQLite (`<data_dir>/client.db`, WAL):

| Table | Contents |
|---|---|
| `projects` | Project and group tree, file list (`data` JSON) |
| `files` | Project file rows (path, size, source, group) |
| `runs` | One AI turn: status, inputs, outputs, trace, confirm/approval, error code |
| `conversations` | Main-panel sessions and messages |
| `companion-conversations` | Companion conversations keyed by file path |
| `file-versions` | Per-file version timeline (snapshots under `file-versions/<id>/`) |

Disk layout:

```text
<data_dir>/
  client.db
  projects-files/<projectId>/<group>/<file>
  file-versions/<fileId>/<versionId>-<name>
  agent-work/gongweidazi-agent/<session>/   # session workspace (cleared each turn)
  dsh-home/                                 # DSH profile, sessions, skills, logs
  office-share/                             # sidecar temp
  backup-before-restore-*/                  # backup before restore
```

## 6. Bundled runtimes

Generated at build time, **not in git**:

| Directory | Contents | Script |
|---|---|---|
| `resources/bin/python-win-x64` | CPython 3.14 + requirements | `office-service/scripts/setup-windows-runtime.mjs` |
| `resources/office-runtime` | Node + LibreOffice Kit | `resources/scripts/setup-office-runtime.mjs` |
| `resources/dsh` | Node 24 + @deepseek-ai/dsh + plugin builds | `resources/scripts/setup-dsh-runtime.mjs` |
| `office_service/models` | OCR / table ONNX models | `resources/scripts/setup-table-models.mjs` |

## 7. Security boundaries

- **Credentials**: only in WebView `localStorage` and the DSH child environment; the patch file
  stores variable names only.
- **DSH sandbox**: `workspace-write`, bounded by the session workspace; escalation goes through an
  approval dialog (once per task).
- **Sidecar**: loopback only; path checks stay within the workspace/allowed directories.
- **Network**: toolbox and local processing do not use the network; only AI requests and tools
  explicitly marked as online do.
- **No telemetry.**

## 8. Extension points

- **New client tool**: add a schema in `dsh-client-tools.ts` and an executor in `sendDshTurn`
  (`executeTool` or `executeWebTool`); companion tools live in `companionExec` in `CompanionPage`.
- **New toolbox operation**: implement in `fileops.py` → register in `packages/shared/src/tools.ts`
  → add `tools.tool.<id>.name/desc` in both language packs.
- **New UI string**: add the key to both catalogs (`zh-CN.json` / `en-US.json`) and use `t()` / `tr()`.
- **New bundled runtime**: put it under `resources/`, resolve it in `paths.rs`, add it to
  `tauri.conf.json` resources.

