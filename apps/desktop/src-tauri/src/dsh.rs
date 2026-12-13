//! Tauri 侧的**接线**：宿主本体在 `dsh-bridge` crate 里（不依赖 Tauri，便于用探针单独真跑）。
//! 这里只做两件事——把 crate 的事件出口接到 `app.emit`，把命令暴露给前端。
//!
//! 前端监听三个事件：
//!   - `dsh-frame`   协议帧原文（`session.event` / `session.status` / 应答）——壳不解释，交给 TS
//!   - `dsh-stream`  token 级流（`{ sessionId, frame }`）
//!   - `dsh-tool-call` 工具调用（`{ id, sessionId, name, args }`）→ 前端执行完调 `dsh_tool_reply`
//!   - `dsh-approval-request` 审批问询（`{ id, sessionId, toolName, reason, displayReason }`）
//!     → 前端弹**通用确认窗**，用户选完调 `dsh_approval_reply`
use crate::commands::AppState;
use serde_json::{json, Value};
use sheetpilot_dsh_bridge::{DshLaunch, DshRegistry, EventSink, ToolReply};
use tauri::Emitter;

/// 把 crate 的事件出口接到 Tauri 事件。每次 start 建一个（持有 AppHandle 的克隆）。
fn tauri_sink(app: tauri::AppHandle) -> EventSink {
    std::sync::Arc::new(move |name: &str, payload: Value| {
        let _ = app.emit(name, payload);
    })
}

/// **授权通行证闸**（见 `docs/CLIENT-PROTECTION-PLAN.md`）。
///
/// 为什么需要它：授权模式（自带 Key）是**直连** —— 客户端拿到明文 Key 后直接打用户自己的上游端点，
/// 平台不再经手每一次调用，于是"授权还有没有效"在运行期**只剩客户端自律**（改两行 JS 就能绕过）。
/// 这道闸把它变回"服务端说了算"：服务端只在授权有效时发票，客户端进这一层之前必须手里有一张。
///
/// ⚠️ **签名校验也在这一层**（`src/ticket.rs`）：放 JS 里，纯前端改包就能绕过；
/// 放这里，两边都得改二进制。中间一度放去 JS（那时 CNG 那条路走不通），后来发现 `ring`
/// 早在依赖树里、正好支持定长 r‖s，就移回来了 —— 见 `ticket.rs` 文件头那段交代。
fn assert_entitled(launch: &DshLaunch) -> Result<(), String> {
    let ticket = launch.entitlement.as_deref().unwrap_or("");
    // 指纹采集失败（拿不到硬件锚点）就空着：与服务端签发时的口径一致（那边拿不到指纹时票里不绑）
    let fp = crate::machine_id::collect_raw().unwrap_or_default();
    crate::ticket::verify(ticket, &fp)
}

/// 拉起一次会话。`tools` 是客户端那份工具目录（单一真源在客户端，插件里不手抄）；
/// `entry` 是入口（`main` / `companion`）——插件据此知道自己在替谁干活。
#[tauri::command]
pub async fn dsh_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    launch: DshLaunch,
    session_id: String,
    tools: Vec<Value>,
    entry: String,
) -> Result<Value, String> {
    // **直连的会话先验通行证**（授权模式那一支）：跑在 spawn 之前，验不过就根本不拉起进程。
    // 平台模式不走这段 —— 那条路每一次调用都过网关，授权由网关判定，用不着第二道。
    if launch.requires_entitlement {
        assert_entitled(&launch)?;
    }
    let host: std::sync::Arc<DshRegistry> = std::sync::Arc::clone(&state.dsh);
    let sink = tauri_sink(app);
    // spawn 与握手是阻塞的（要等 initialize 应答），别占住主线程
    tauri::async_runtime::spawn_blocking(move || host.start(sink, &launch, &session_id, tools, &entry))
        .await
        .map_err(|e| format!("dsh_start 任务失败: {e}"))?
}

/// 给当前会话发一句话。turn 的过程走上面三个事件，不从这里返回。
#[tauri::command]
pub async fn dsh_prompt(
    state: tauri::State<'_, AppState>,
    session_id: String,
    text: String,
) -> Result<Value, String> {
    let host: std::sync::Arc<DshRegistry> = std::sync::Arc::clone(&state.dsh);
    tauri::async_runtime::spawn_blocking(move || host.prompt(&session_id, &text))
        .await
        .map_err(|e| format!("dsh_prompt 任务失败: {e}"))?
}

/// 下发取消（走 loopback 到插件 → `agent.cancel`）。**SDK 协议线上没有这个方法。**
#[tauri::command]
pub async fn dsh_cancel(state: tauri::State<'_, AppState>, session_id: String) -> Result<(), String> {
    let host: std::sync::Arc<DshRegistry> = std::sync::Arc::clone(&state.dsh);
    tauri::async_runtime::spawn_blocking(move || host.cancel(&session_id))
        .await
        .map_err(|e| format!("dsh_cancel 任务失败: {e}"))?
}

/// 前端跑完一次工具调用后回话（工具实现在客户端，壳只搬运）。
/// ⚠️ **必须带 sessionId**：工具 id 在每个宿主内自增，两个会话会重号，光凭 id 分不出该回谁。
/// 用户在审批弹窗上选完 → 把结论回给挂起的那次审批。
///
/// `outcome` 只认 dsh 词表里那三个（`allowed-once` / `rejected` / `cancelled`）——
/// 认不出的一律由上层 fail closed，**绝不在这里放行**。
#[tauri::command]
pub async fn dsh_approval_reply(
    state: tauri::State<'_, AppState>,
    session_id: String,
    id: u64,
    outcome: String,
) -> Result<(), String> {
    state.dsh.reply_approval(&session_id, id, outcome)
}

#[tauri::command]
pub async fn dsh_tool_reply(
    state: tauri::State<'_, AppState>,
    session_id: String,
    id: u64,
    ok: bool,
    markdown: String,
) -> Result<(), String> {
    state.dsh.reply_tool(&session_id, id, ToolReply { ok, markdown })
}

/// 停掉**一个**会话（主面板换会话 / 伴随窗关闭）。关 stdin → EOF 干净收工；taskkill 树 + Job Object 兜底。
#[tauri::command]
pub async fn dsh_stop(state: tauri::State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.dsh.stop(&session_id);
    Ok(())
}

/// 排障用：这个会话的进程在不在、插件连没连上、以及当前开着哪些会话。
#[tauri::command]
pub async fn dsh_status(state: tauri::State<'_, AppState>, session_id: String) -> Result<Value, String> {
    let (running, plugin_connected) = state.dsh.status(&session_id);
    Ok(json!({
        "running": running,
        "pluginConnected": plugin_connected,
        "sessions": state.dsh.running_sessions(),
    }))
}
