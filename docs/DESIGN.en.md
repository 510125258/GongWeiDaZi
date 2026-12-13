# Design

**English** | [简体中文](DESIGN.zh.md)

This document covers product goals, interaction structure and key design trade-offs. Implementation
details are in [ARCHITECTURE.en.md](ARCHITECTURE.en.md).

## 1. Goals and non-goals

**Goals**

- Put "work with files" and "ask an AI for help" into one **local** workspace.
- The user always knows where files are, which copy the AI changed, what the previous version was,
  and what this run will produce.
- Chinese and English are equal: UI, catalogs and AI reply language switch together.

**Non-goals**

- No cloud accounts, collaboration or online storage.
- No bundled local LLM.
- Not cross-platform: Office/WPS COM and bundled engines target Windows only.

## 2. Principles

1. **Local first**: files never leave the machine; only AI requests reach the user's endpoint.
2. **One workspace**: project tree, preview and AI panel share the same files and versions — no second
   source of truth.
3. **Humans decide checkpoints**: content, format, theme and privileged actions are confirmed in
   dialogs; the model does not run silently to the end.
4. **Traceable outputs**: deliverables are named by the model via `present`; a version is kept before
   landing; preview and disk stay consistent.
5. **Two languages, equal weight**: every new string goes into both catalogs; a missing key is a bug.
6. **Errors in plain language**: error code → actionable explanation; no engine names, stack traces
   or internal numbers.

## 3. Information architecture

```mermaid
flowchart LR
  T[Toolbox] --> TT[Categories / search / tool page]
  P[Projects] --> PL[Project list]
  PL --> PW[Project workspace]
  PW --> TREE[Directory tree]
  PW --> PREVIEW[Preview]
  PW --> AI[AI panel]
  PREVIEW --> REPORT[Report designer]
  PREVIEW --> ICANVAS[i-canvas editor]
  AI --> CONFIRM[Confirm / theme gallery]
  AI --> APPROVAL[Approval dialog]
  PW --> COMPANION[Companion window]
```

### 3.1 Toolbox

- 227 operations grouped by category; frequent tools, search and category counts at the top.
- A tool page has "Pending / Generated" on the left and parameters/results on the right; no AI, no tokens.

### 3.2 Project workspace

- **Tree**: projects, groups, files; drag-and-drop, multi-select, context menu.
- **Preview**: xlsx/docx/pptx/pdf/images/code/Markdown; toolbar with zoom, fullscreen, version
  history and "open in real Office/WPS".
- **AI panel**: session switcher, file list, prompt, process area (steps/tool cards/streaming text),
  output cards.

### 3.3 AI panel

- **Visible process**: tool calls, thinking and streaming text on a timeline; summary kept after the run.
- **Choice echo**: the user's choices are rendered inside the reply together with the question that
  prompted them — no separate user message.
- **Confirm**: `confirm` supports single, multi and a 96-theme gallery; the footer has "Let AI decide".
- **Approval**: escalation asks the user, with scope ("valid for this task") and "Deny / Not now".

### 3.4 Companion window

- Always-on-top mini window bound to the open file (Excel/Word/PPT/WPS).
- App badge and file name at the top; pin, new session, close.
- Edits apply to the open instance directly; auto-save, version snapshot, live preview refresh.

### 3.5 Reports

```mermaid
flowchart LR
  A[Read data / verify definitions] --> B[Confirm content]
  B --> C[Confirm formats<br/>HTML/Excel/Word/PPT/PDF]
  C --> D[Confirm theme<br/>96-theme gallery]
  D --> E[Compute once]
  E --> F[Render each format]
  F --> G[Self-check layout]
  G --> H[present deliverables]
```

- Numbers and definitions are computed once; every format matches item by item.
- Themes only change colors, never font size/layout; dark themes use a light background plus accent
  colors in Excel/Word.
- HTML is a single self-contained file with inline ECharts; PDF comes from a print layout.

## 4. Data and version semantics

- **Project files** are the only truth; AI intermediates live in the session workspace and only
  `present`-named deliverables are landed.
- **Versions** are captured **before** a change; rollback also saves the current version first.
- **Workspace is cleared each turn**: copies and intermediates from the previous turn are not reused;
  to keep working on an output, select it as input again.
- **Companion** edits the open file in place: snapshot before, version only when changed.

## 5. Visual and language system

- Built on Ant Design; product blue as the accent, dark-blue gradient for the title bar.
- Readability first; tool cards use both icon and category color.
- UI uses system fonts; i-canvas font options pass font names and render with system fonts.
- **i18n**:
  - `zh-CN.json` is the reference key set; `en-US.json` must match one-to-one (currently 4776 keys each).
  - Components use `t()`; leaf modules use `tr()` from `error.ts`.
  - AI reply language is injected by `languageRule`: follows the UI by default, overridable in the prompt.
  - Chinese data values (theme group/name, default session names) are mapped for display per language.

## 6. Errors and empty states

- Empty project/file lists offer the next action (drag in, add, paste) instead of "No data".
- Failure cards give a plain-language reason and a retry action; quota, missing files and preview
  failures each have dedicated copy.
- Tool errors are shown as-is (both model and user see the reason); never silently succeed.

## 7. Accessibility and usability

- Icon buttons have `title`/`aria-label`; dialogs have clear primary/secondary actions.
- At narrow widths the three columns collapse (tree / preview / AI).
- Scrollbars are always visible (Windows overlay scrollbars disabled at the app level) to avoid the
  "cannot scroll" illusion.
