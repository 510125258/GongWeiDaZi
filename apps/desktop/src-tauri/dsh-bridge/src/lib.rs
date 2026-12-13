//! DeepSeek Harness 宿主：进程托管 + JSON-RPC 组帧 + loopback 桥。
//!
//! 这是方案 §1.2 里的**第一样"删不掉的接触面"**——壳的电源线：总得有人把 dsh 拉起来、
//! 把帧搬来搬去。它不是 AI 底座（底座整条在 dsh 里），所以我们不在这里做任何决策。
//!
//! 与 `sidecar.rs` 的两处关键差异：
//!   1. **stdout 必须管道**（那是 JSON-RPC 协议流，独占）；sidecar 是把 stdout 重定向进日志文件。
//!      诊断一律走 stderr，我们也把 stderr 收进日志文件。
//!   2. 多一条 **loopback TCP**（127.0.0.1，裸 TCP + 换行 JSON），给自研插件回灌工具调用／
//!      转发 token 流／下发取消。协议见 `packages/dsh-plugin-host-bridge/src/bridge.ts`。
//!
//! ⚠️ 本文件不做：自愈 supervisor（后续加，照 `sidecar.rs` 的形状）、断线重连、并发会话。
//!    当前假设与插件侧一致——**一个活跃会话一个进程**。

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;

pub mod config;
pub mod preflight;
use config::PatchConfig;
use serde_json::{json, Value};

/// 事件出口：宿主不认识 Tauri，只把「事件名 + 载荷」丢出去。
/// Tauri 层把它接到 `app.emit`；探针/测试接成打印。
pub type EventSink = Arc<dyn Fn(&str, Value) + Send + Sync>;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 按入口裁 dsh **自带**工具（方案 §2.4）。`allow` 只留、`deny` 去掉，可同时给。
/// ⚠️ 名字必须真实存在——`ctx.tools.restrict` 遇到未知名字会整条失败。
#[derive(Debug, Clone, Default, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinToolFilter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deny: Option<Vec<String>>,
}

/// 启动参数：由前端给全（dev 走源码，打包走 exe，路径不写死在这一层）。
// ⚠️ `rename_all = "camelCase"` 是**必须的**：Tauri 只对**顶层命令参数**做 camelCase→snake_case 转换，
//    **结构体内部的字段不转**。少了它，客户端传 `patch: { agentBaseUrl }` 会在反序列化时炸
//    （`missing field agent_base_url`）——实测踩过。三个结构体都要带。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DshLaunch {
    /// 可执行文件（dev：`node`；打包：`deepseek-harness-sdk-runtime-win-x64.exe` 的绝对路径）
    pub program: String,
    /// **基础参数**（不含 `--profile` / `--patch`——那两个由 `start()` 拼）。
    /// dev：`["--import","tsx/esm","<repo>/apps/cli/src/bin.ts"]`；打包：空数组。
    pub base_args: Vec<String>,
    /// **会话工作区**（agent 的 cwd，走 `initialize` 传进去）。
    /// ⚠️ 沙箱的写边界跟的是**它**，不是进程 cwd（sandbox 子系统的原话：*A session cwd is its
    ///    workspace-write boundary*；部署默认的 `process.cwd()` 只在会话没给 cwd 时兜底）。
    pub cwd: String,
    /// **进程 cwd**（`current_dir`）。它决定 `node --import tsx/esm` 这类**模块解析**能不能找到东西：
    /// dev 必须指 harness 仓，指到工作区就会 `Cannot find package 'tsx'`（实测踩过）。
    /// 打包版用自带 exe，没有这个约束，填工作区即可。
    pub process_cwd: String,
    /// dsh 的 home（会话、profile、凭据都在这儿）
    pub dsh_home: String,
    /// 路由名（我们自己声明的网关，dev/prod 都叫 `sheetpilot`）
    pub provider: String,
    /// **模型 id**——必须与 patch 里声明的目录**逐字一致**，否则 dsh 直接拒：
    /// `pi-ai provider "sheetpilot" has no configured model "<id>"`（实测踩过）。
    pub model: String,
    /// 额外环境变量（如 `DSH_PRIMARY_RUNTIME`、模型凭据引用）
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// patch 的输入——**由 `start()` 生成**（产品路径），调用方不手写 patch 文件。
    pub patch: PatchConfig,
    /// 按入口裁 dsh 自带工具；不填=不裁（自带 26 个全留）
    #[serde(default)]
    pub builtin_tools: Option<BuiltinToolFilter>,
    /// **这一轮是不是直连**（授权模式自带 Key）。为真时 `dsh_start` 必须先验通行证才放行 ——
    /// 直连不走平台，授权到期在运行期本来没有任何人查（改两行 JS 就能绕过）。
    #[serde(default)]
    pub requires_entitlement: bool,
    /// 服务端签发的授权通行证（72h，绑机器指纹，**非对称签名、客户端本地验签**）。
    /// **只走内存**，不落盘。见 `src/ticket.rs`。
    #[serde(default)]
    pub entitlement: Option<String>,
}

/// 一次待回答的请求（发出去等回应）。
struct Pending {
    tx: mpsc::Sender<Value>,
}

/// 一次挂起的工具调用（插件发来 → 转给 WebView → 等它回）。
struct PendingTool {
    tx: mpsc::Sender<ToolReply>,
}

/// 一次挂起的**审批**（插件发来 → 转给 WebView 弹窗 → 等用户的选择）。
///
/// 与工具调用同一套往返，只是 payload 不同：审批问的是"这一次动作准不准"，
/// 回话是词表里那四个之一（`allowed-once` / `rejected` / `cancelled` / `unavailable`）。
struct PendingApproval {
    tx: mpsc::Sender<String>,
}

/// WebView 回的判据：`ok=false` 时把 markdown 当失败信息抛回模型（dsh 会记成 isError）。
#[derive(Debug, Clone, Deserialize)]
pub struct ToolReply {
    pub ok: bool,
    #[serde(default)]
    pub markdown: String,
}

pub struct DshHost {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    job: Mutex<Option<usize>>,
    /// JSON-RPC 请求 id → 等待者
    pending: Arc<Mutex<HashMap<u64, Pending>>>,
    /// 工具调用 id（自增）→ 等待 WebView 回话
    pending_tools: Arc<Mutex<HashMap<u64, PendingTool>>>,
    /// 审批 id（自增）→ 等待 WebView 弹窗回话
    pending_approvals: Arc<Mutex<HashMap<u64, PendingApproval>>>,
    next_rpc_id: AtomicU64,
    next_tool_id: AtomicU64,
    next_approval_id: AtomicU64,
    /// loopback 端口与一次性 token（每次启动重生成）
    bridge_port: Mutex<u16>,
    bridge_token: Mutex<String>,
    /// **插件那一条连接**的写半（握手成功后存进来）。
    /// ⚠️ 取消必须写在**这一条**上——另开一条连接写 `cmd` 是到不了插件的（它会连到一个
    ///    没人读的新连接上）。这是纸面推演容易漏、实测必炸的一处。
    plugin_conn: Arc<Mutex<Option<TcpStream>>>,
    session_id: Mutex<String>,
    /// 这个会话属于哪个入口（`main` / `companion`）——注册表靠它做"一个入口一个活会话"的清理。
    entry: Mutex<String>,
    stop_flag: Arc<AtomicBool>,
    /// 插件是否已连上（排障用：连不上说明插件没加载或 token 不对）
    plugin_connected: Arc<AtomicBool>,
}

impl Default for DshHost {
    fn default() -> Self {
        Self::new()
    }
}

impl DshHost {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            stdin: Mutex::new(None),
            job: Mutex::new(None),
            pending: Arc::new(Mutex::new(HashMap::new())),
            pending_tools: Arc::new(Mutex::new(HashMap::new())),
            pending_approvals: Arc::new(Mutex::new(HashMap::new())),
            next_rpc_id: AtomicU64::new(1),
            next_tool_id: AtomicU64::new(1),
            next_approval_id: AtomicU64::new(1),
            bridge_port: Mutex::new(0),
            bridge_token: Mutex::new(String::new()),
            plugin_conn: Arc::new(Mutex::new(None)),
            session_id: Mutex::new(String::new()),
            entry: Mutex::new(String::new()),
            stop_flag: Arc::new(AtomicBool::new(false)),
            plugin_connected: Arc::new(AtomicBool::new(false)),
        }
    }

    /// 这个会话属于哪个入口（见注册表的"一个入口一个活会话"清理）。
    pub fn entry(&self) -> String {
        self.entry.lock().unwrap().clone()
    }

    pub fn is_running(&self) -> bool {
        self.child.lock().unwrap().is_some()
    }

    pub fn plugin_connected(&self) -> bool {
        self.plugin_connected.load(Ordering::Relaxed)
    }

    /// 拉起 dsh 并做握手。`tools` 是客户端那份工具目录（单一真源在客户端，插件里不手抄）。
    pub fn start(
        &self,
        sink: EventSink,
        launch: &DshLaunch,
        session_id: &str,
        tools: Vec<Value>,
        entry: &str,
    ) -> Result<Value, String> {
        if self.is_running() {
            return Err("dsh 已在运行".into());
        }
        *self.session_id.lock().unwrap() = session_id.to_string();
        *self.entry.lock().unwrap() = entry.to_string();
        // ⚠️ **先建 DSH_HOME**：下面两个文件（启动描述、patch）都写在它下面，而 `write_patch`
        //    里的 `create_dir_all` 排在描述文件**之后**——首次使用时目录还不存在，
        //    描述文件那一步就报"找不到指定的路径"（os error 3）。这条只有**真实链路**才暴露：
        //    之前跑的都是已经存在的 home。实测踩过。
        std::fs::create_dir_all(&launch.dsh_home).map_err(|e| format!("建 DSH_HOME 失败: {e}"))?;

        // ---- 1. loopback：先绑定再 spawn，保证插件一连就有地方落 ----
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("绑定 loopback 失败: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let token = format!("{}{}", std::process::id(), now_millis());
        *self.bridge_port.lock().unwrap() = port;
        *self.bridge_token.lock().unwrap() = token.clone();

        // ---- 2. 启动描述文件（插件读它；目录走文件是为了让注册在 apply() 里同步完成） ----
        // ⚠️ 写进 `DSH_HOME` 而**不是工作区**：工作区是 agent 的世界，我们自己的内部文件落在那里
        //    会被它看见，还可能被「收工扫描」当成产出落进项目树。这条是自查发现的（原写法就是工作区）。
        // ⚠️ **会话 id 不能直接进文件名**：伴随小窗的会话 id 是 `companion:<路径>`，带 `:` 和 `/`，
        //    在 Windows 上是**非法文件名**——`std::fs::write` 当场报"文件名、目录名或卷标语法不正确"。
        //    实测就是这么翻的（主面板的 id 是 uuid，所以一直没暴露）。
        //    清洗成安全字符 + 尾巴缀一个哈希：既保持可读，又不会两个不同会话撞成同一个文件。
        let descriptor_name = sanitize_for_filename(session_id);
        let descriptor_path = format!("{}\\dsh-descriptor-{}.json", launch.dsh_home, descriptor_name);
        let mut descriptor = json!({
            "bridge": { "host": "127.0.0.1", "port": port, "token": token, "sessionId": session_id, "entry": entry },
            "tools": tools,
        });
        if let Some(filter) = &launch.builtin_tools {
            descriptor["builtin"] = serde_json::to_value(filter).unwrap_or(Value::Null);
        }
        std::fs::write(&descriptor_path, serde_json::to_string_pretty(&descriptor).unwrap())
            .map_err(|e| format!("写启动描述失败: {e}"))?;

        // ---- 3. spawn：stdout 管道（协议），stderr 进日志 ----
        let log_path = format!("{}\\dsh.stderr.log", launch.dsh_home);
        let log = std::fs::OpenOptions::new().create(true).append(true).open(&log_path)
            .map_err(|e| format!("打开 dsh 日志失败: {e}"))?;
        let log2 = log.try_clone().map_err(|e| e.to_string())?;

        // ---- 0. 产品路径的前置：工作区可授权 + profile 就绪 + 生成 patch ----
        // 放在最前面：它是**环境**问题，不是配置问题——不先处理的话，用户会拿到一个
        // "能启动、能对话、但每条命令都被拒"的 agent，而界面上只显示"什么都做不了"。
        // 判据是沙箱真正要的 `WRITE_OWNER`（不是属主隐式就有的 `WRITE_DAC`），
        // 见 `preflight` 模块头：数据盘上的目录默认没有它。
        if let Some(note) = preflight::ensure_workspace_sandboxable(&launch.cwd)? {
            eprintln!("[dsh] {note}");
        }
        // 这两步失败就别启动了——手写/漂移的 patch 会让权限、隐私、模型 id 悄悄不对（都是静默失败）。
        let initialized = config::ensure_profile(&launch.program, &launch.base_args, &launch.process_cwd, &launch.dsh_home)?;
        if initialized {
            eprintln!("[dsh] 首次使用：已从 sdk 模板初始化 profile `{}`", config::PROFILE);
        }
        // 直连配置缺项要**在生成之前**报出来（生成出来的空路由只会在调用上游时才炸，
        // 而且报得很难懂）。平台那支不校验，一字不动。
        config::validate(&launch.patch)?;
        let patch_path = config::write_patch(&launch.dsh_home, &launch.patch)?;
        // 我们那份协作约定 skill（用户级根，跨会话共用）——不写它，模型就不知道
        // "关键节点要用 confirm 把决定交给人"，弹窗永远不出现。
        config::ensure_skills(&launch.dsh_home)?;

        let mut cmd = Command::new(&launch.program);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.args(&launch.base_args)
            .args(["--profile", config::PROFILE, "--patch", &patch_path])
            .current_dir(&launch.process_cwd)
            .env("DSH_HOME", &launch.dsh_home)
            .env("SHEETPILOT_BRIDGE", &descriptor_path)
            .envs(&launch.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(log2));

        let mut child = cmd.spawn().map_err(|e| format!("spawn dsh 失败: {e}"))?;
        let stdin = child.stdin.take().ok_or("拿不到 dsh stdin")?;
        let stdout = child.stdout.take().ok_or("拿不到 dsh stdout")?;

        #[cfg(windows)]
        let raw = {
            use std::os::windows::io::AsRawHandle;
            child.as_raw_handle()
        };
        *self.stdin.lock().unwrap() = Some(stdin);
        *self.child.lock().unwrap() = Some(child);
        #[cfg(windows)]
        // 🧪 排查开关：`SHEETPILOT_NO_JOB=1` 时不挂 Job Object。
        //    ⚠️ **已经试过：不是它**（2026-10-01）。动机是"桌面端沙箱授权失败而控制台探针正常"，
        //    怀疑是这个 KILL_ON_JOB_CLOSE；实测关掉后**照样报同一个错**。留着开关只是省得下次再改一遍。
        //    挂 job 是防孤儿的兜底（`stop()` 里还有 taskkill /T），默认仍是挂。
        if std::env::var("SHEETPILOT_NO_JOB").is_err() {
            self.attach_kill_on_job_close(raw);
        }

        // ---- 4. 读帧线程：stdout 每行一帧；有 id 无 method = 应答，有 method = 通知 ----
        let pending = Arc::clone(&self.pending);
        let sink_frames = Arc::clone(&sink); // 读帧线程拿走一份，`sink` 本体留给下面的 loopback
        let frame_session = session_id.to_string();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    eprintln!("[dsh] 非 JSON 帧: {}", &line[..line.len().min(200)]);
                    continue;
                };
                let has_method = msg.get("method").is_some();
                if !has_method {
                    if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                        if let Some(p) = pending.lock().unwrap().remove(&id) {
                            let _ = p.tx.send(msg);
                            continue;
                        }
                    }
                }
                // 通知（或没有等待者的应答）：原文交给前端去解释——壳不解释协议。
                // ⚠️ **带上 sessionId**：主面板与伴随小窗会同时各跑一个会话，前端按它过滤，
                //    不带的话两个窗口的过程区会互相串（`dsh-stream` / `dsh-tool-call` 本来就带）。
                sink_frames("dsh-frame", json!({ "line": line, "sessionId": frame_session }));
            }
            eprintln!("[dsh] stdout 结束（进程退出？）");
        });

        // ---- 5. loopback 接受线程：接插件那一条连接 ----
        self.spawn_bridge_listener(sink, listener, token);

        // ---- 6. 握手 ----
        // 失败时把 stderr 尾巴带上：只回一句"超时"是没法排障的（profile 装错、peer 网闸、
        // 插件抛错都只会体现在 stderr 里）。
        let init = self.request(json!({
            "jsonrpc": "2.0",
            "method": "initialize",
            "params": { "cwd": launch.cwd, "provider": launch.provider, "model": launch.model }
        }), Duration::from_secs(30));
        match init {
            Ok(v) => Ok(v),
            Err(e) => {
                let tail = read_stderr_tail(&log_path, 4000);
                self.stop();
                Err(format!("dsh 握手失败：{e}\n--- dsh stderr 尾巴 ---\n{tail}"))
            }
        }
    }

    /// 发一条 JSON-RPC 请求并等应答（按 id 关联）。
    pub fn request(&self, mut frame: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_rpc_id.fetch_add(1, Ordering::Relaxed);
        frame["id"] = json!(id);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, Pending { tx });
        self.write_frame(&frame)?;
        match rx.recv_timeout(timeout) {
            Ok(v) => {
                if let Some(err) = v.get("error") {
                    return Err(format!("dsh 返回错误: {err}"));
                }
                Ok(v.get("result").cloned().unwrap_or(Value::Null))
            }
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err("等 dsh 应答超时".into())
            }
        }
    }

    /// 给 dsh 发一句话（turn 的输出走 `dsh-frame` 事件流，不从这里返回）。
    pub fn prompt(&self, session_id: &str, text: &str) -> Result<Value, String> {
        self.request(json!({
            "jsonrpc": "2.0",
            "method": "session/prompt",
            "params": {
                "sessionId": session_id,
                // ⚠️ 字段名是 contentBlocks，不是 content（第 0 期实测猜错会直接 -32603）
                "contentBlocks": [{ "type": "text", "text": text }]
            }
        }), Duration::from_secs(30))
    }

    /// WebView 执行完一次工具调用后回话。
    pub fn reply_tool(&self, id: u64, reply: ToolReply) -> Result<(), String> {
        let p = self.pending_tools.lock().unwrap().remove(&id).ok_or("工具调用不存在或已回话")?;
        p.tx.send(reply).map_err(|e| e.to_string())
    }

    /// WebView 弹窗问完用户后回话（审批）。
    pub fn reply_approval(&self, id: u64, outcome: String) -> Result<(), String> {
        let p = self.pending_approvals.lock().unwrap().remove(&id).ok_or("审批不存在或已回话")?;
        p.tx.send(outcome).map_err(|e| e.to_string())
    }

    /// 下发取消给插件（SDK 协议线上没有取消方法，只有插件能调 `agent.cancel`）。
    pub fn cancel(&self, session_id: &str) -> Result<(), String> {
        // ⚠️ 必须写在**插件那一条连接**上——另开一条连接写 `cmd` 是到不了插件的
        //    （新连接会连到一个没人读的地方）。这是纸面推演容易漏、实测必炸的一处。
        let mut slot = self.plugin_conn.lock().unwrap();
        let conn = slot.as_mut().ok_or("插件还没连上桥，无法下发取消")?;
        let frame = json!({ "t": "cmd", "c": "cancel", "sessionId": session_id });
        conn.write_all(format!("{frame}\n").as_bytes()).map_err(|e| format!("下发取消失败: {e}"))?;
        conn.flush().map_err(|e| e.to_string())
    }

    pub fn stop(&self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        {
            let mut slot = self.stdin.lock().unwrap();
            if let Some(mut stdin) = slot.take() {
                let _ = stdin.write_all(b""); // 关 stdin → sdk-app 视作 EOF 干净收工
                drop(stdin);
            }
        }
        if let Some(mut c) = self.child.lock().unwrap().take() {
            #[cfg(windows)]
            {
                let pid = c.id();
                let mut k = Command::new("taskkill");
                k.creation_flags(CREATE_NO_WINDOW);
                let _ = k.args(["/F", "/T", "/PID", &pid.to_string()])
                    .stdout(Stdio::null()).stderr(Stdio::null())
                    .spawn().and_then(|mut p| p.wait());
            }
            #[cfg(not(windows))]
            {
                let _ = c.kill();
            }
            let _ = c.wait();
        }
        #[cfg(windows)]
        if let Some(handle) = self.job.lock().unwrap().take() {
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(
                    windows::Win32::Foundation::HANDLE(handle as *mut std::ffi::c_void));
            }
        }
        self.plugin_connected.store(false, Ordering::Relaxed);
    }

    fn write_frame(&self, frame: &Value) -> Result<(), String> {
        let mut slot = self.stdin.lock().unwrap();
        let stdin = slot.as_mut().ok_or("dsh 未在运行")?;
        stdin.write_all(format!("{frame}\n").as_bytes()).map_err(|e| format!("写 dsh stdin 失败: {e}"))?;
        stdin.flush().map_err(|e| e.to_string())
    }

    /// loopback 接受线程：接上插件后逐行读，分派 hello / req / ev。
    fn spawn_bridge_listener(&self, sink: EventSink, listener: TcpListener, token: String) {
        let pending_tools = Arc::clone(&self.pending_tools);
        let next_tool_id = Arc::new(AtomicU64::new(self.next_tool_id.load(Ordering::Relaxed)));
        let pending_approvals = Arc::clone(&self.pending_approvals);
        let next_approval_id = Arc::new(AtomicU64::new(self.next_approval_id.load(Ordering::Relaxed)));
        let plugin_connected = Arc::clone(&self.plugin_connected);
        let plugin_conn = Arc::clone(&self.plugin_conn);
        let session_id = self.session_id.lock().unwrap().clone();

        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let Ok(peer) = stream.peer_addr() else { continue };
                if !peer.ip().is_loopback() {
                    eprintln!("[dsh] 拒绝非本地连接: {peer}");
                    continue;
                }
                let sink2 = Arc::clone(&sink);
                let token2 = token.clone();
                let pt = Arc::clone(&pending_tools);
                let nid = Arc::clone(&next_tool_id);
                let pa = Arc::clone(&pending_approvals);
                let naid = Arc::clone(&next_approval_id);
                let connected = Arc::clone(&plugin_connected);
                let conn_slot = Arc::clone(&plugin_conn);
                let sid = session_id.clone();
                std::thread::spawn(move || {
                    serve_plugin(sink2, stream, &token2, pt, nid, pa, naid, connected, conn_slot, &sid);
                });
            }
        });
    }

    #[cfg(windows)]
    fn attach_kill_on_job_close(&self, raw_handle: *mut std::ffi::c_void) {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        use windows::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        unsafe {
            let Ok(job) = CreateJobObjectW(None, PCWSTR::null()) else { return };
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                &info as *const _ as *const _, std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32).is_err() {
                let _ = CloseHandle(job);
                return;
            }
            if AssignProcessToJobObject(job, HANDLE(raw_handle)).is_err() {
                let _ = CloseHandle(job);
                return;
            }
            *self.job.lock().unwrap() = Some(job.0 as usize);
        }
    }
}

/// 服务插件那一条连接。每个请求照协议应答；工具调用转给 WebView，等它回话。
fn serve_plugin(
    sink: EventSink,
    stream: TcpStream,
    token: &str,
    pending_tools: Arc<Mutex<HashMap<u64, PendingTool>>>,
    next_tool_id: Arc<AtomicU64>,
    pending_approvals: Arc<Mutex<HashMap<u64, PendingApproval>>>,
    next_approval_id: Arc<AtomicU64>,
    plugin_connected: Arc<AtomicBool>,
    plugin_conn: Arc<Mutex<Option<TcpStream>>>,
    session_id: &str,
) {
    let mut write_half = match stream.try_clone() {
        Ok(s) => s,
        Err(e) => { eprintln!("[dsh] 桥连接克隆失败: {e}"); return; }
    };
    let reader = BufReader::new(stream);
    let mut greeted = false;
    for line in reader.lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() { continue; }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };

        match msg.get("t").and_then(Value::as_str) {
            Some("hello") => {
                if msg.get("token").and_then(Value::as_str) != Some(token) {
                    eprintln!("[dsh] 桥握手 token 不对，断开");
                    return;
                }
                greeted = true;
                // 存下写半：取消要从这一条回去（见 DshHost::plugin_conn 的注释）
                *plugin_conn.lock().unwrap() = write_half.try_clone().ok();
                plugin_connected.store(true, Ordering::Relaxed);
                eprintln!("[dsh] 插件已连上桥（entry={:?}）", msg.get("entry"));
            }
            Some("req") if greeted => {
                let id = msg.get("id").cloned().unwrap_or(Value::Null);
                match msg.get("m").and_then(Value::as_str) {
                    Some("tool") => {
                        let tool_id = next_tool_id.fetch_add(1, Ordering::Relaxed);
                        let (tx, rx) = mpsc::channel();
                        pending_tools.lock().unwrap().insert(tool_id, PendingTool { tx });
                        // 转给 WebView 去执行（工具实现在客户端，壳不解释参数）
                        sink("dsh-tool-call", json!({
                            "id": tool_id,
                            "sessionId": session_id,
                            "name": msg.get("name").cloned().unwrap_or(Value::Null),
                            "args": msg.get("args").cloned().unwrap_or(Value::Null),
                        }));
                        // ⚠️ `confirm` 这类会挂很久（用户几分钟后才点）——这里等的是**无限长**，
                        //    不能设超时，否则正中 §2.6 那条地雷。
                        match rx.recv() {
                            Ok(reply) => {
                                let out = json!({ "t": "res", "id": id, "ok": true,
                                    "data": { "ok": reply.ok, "markdown": reply.markdown } });
                                let _ = write_half.write_all(format!("{out}\n").as_bytes());
                            }
                            Err(_) => {
                                let out = json!({ "t": "res", "id": id, "ok": false, "message": "WebView 未回话" });
                                let _ = write_half.write_all(format!("{out}\n").as_bytes());
                            }
                        }
                    }
                    Some("approval") => {
                        // 审批问询：转给 WebView 弹**通用**确认窗，**等用户点**（与 confirm 一样无限长，
                        // 不设超时——用户可能几分钟后才决定）。
                        let ap_id = next_approval_id.fetch_add(1, Ordering::Relaxed);
                        let (tx, rx) = mpsc::channel();
                        pending_approvals.lock().unwrap().insert(ap_id, PendingApproval { tx });
                        sink("dsh-approval-request", json!({
                            "id": ap_id,
                            "sessionId": session_id,
                            "toolName": msg.get("toolName").cloned().unwrap_or(Value::Null),
                            "callId": msg.get("callId").cloned().unwrap_or(Value::Null),
                            "reason": msg.get("reason").cloned().unwrap_or(Value::Null),
                            "displayReason": msg.get("displayReason").cloned().unwrap_or(Value::Null),
                        }));
                        match rx.recv() {
                            Ok(outcome) => {
                                let out = json!({ "t": "res", "id": id, "ok": true,
                                    "data": { "outcome": outcome } });
                                let _ = write_half.write_all(format!("{out}\n").as_bytes());
                            }
                            Err(_) => {
                                let out = json!({ "t": "res", "id": id, "ok": false,
                                    "message": "WebView 未回话" });
                                let _ = write_half.write_all(format!("{out}\n").as_bytes());
                            }
                        }
                    }
                    other => {
                        let out = json!({ "t": "res", "id": id, "ok": false,
                            "message": format!("未知请求 {}", other.unwrap_or("<无>")) });
                        let _ = write_half.write_all(format!("{out}\n").as_bytes());
                    }
                }
            }
            // token 级流：单向，原文转给前端
            Some("ev") => {
                if let Some(frame) = msg.get("frame") {
                    sink("dsh-stream", json!({
                        "sessionId": msg.get("sessionId").cloned().unwrap_or(json!(session_id)),
                        "frame": frame,
                    }));
                }
            }
            _ => {}
        }
    }
    plugin_connected.store(false, Ordering::Relaxed);
    *plugin_conn.lock().unwrap() = None;
    eprintln!("[dsh] 桥连接结束");
}

fn now_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// 把会话 id 洗成**能当文件名**的样子：只留字母数字与 `._-`，其余换成 `_`；再缀一个哈希。
///
/// 为什么要哈希：不同会话可能洗成同名（`a:b` 与 `a/b` 都变 `a_b`），撞名会让后起的那个
/// **读到前一个的描述符**（token/端口全错，插件连不上桥，而报错只会说"插件没连上"——很难查）。
fn sanitize_for_filename(session_id: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    session_id.hash(&mut h);
    let digest = h.finish();
    let mut safe: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
        .collect();
    // 路径可能很长（伴随窗的 id 里带着整条文件路径）——截断，哈希才是唯一性来源
    if safe.len() > 48 {
        safe.truncate(48);
    }
    format!("{safe}-{digest:016x}")
}

/// **按会话管理的宿主集合**：每个会话一个 `DshHost`（一个进程、一个 dsh 会话）。
///
/// 为什么要这一层：主面板与伴随小窗**会同时各有一次会话**（方案 §2.8：两个入口的会话体验
/// 必须完全一样，那自然意味着两个都得能跑）。而 `DshHost` 自己只装得下一个子进程，且 dsh 的
/// 会话**不能跨进程续**（§2.2）——所以"一个进程一个会话"这条约束落在 `DshHost` 上，
/// 而"同时能有几个"落在这里。
///
/// ⚠️ 工具调用 id 只在**各自宿主内**自增，所以 `reply_tool` **必须带 sessionId** 才找得到该回谁：
///    两个会话的 id 会重号，光凭 id 分不出来。
#[derive(Default)]
pub struct DshRegistry {
    hosts: Mutex<HashMap<String, Arc<DshHost>>>,
}

impl DshRegistry {
    pub fn new() -> Self {
        Self { hosts: Mutex::new(HashMap::new()) }
    }

    /// 取该会话的宿主（没有就建一个）。**不要用 `entry().or_insert_with`**：
    /// `Arc::clone` 与插入要在同一把锁下完成，否则并发起会话会各建一个、互相覆盖。
    fn host_of(&self, session_id: &str) -> Arc<DshHost> {
        let mut hosts = self.hosts.lock().unwrap();
        Arc::clone(hosts.entry(session_id.to_string()).or_insert_with(|| Arc::new(DshHost::new())))
    }

    /// 起一次会话。同名会话已在跑由 `DshHost::start` 自己拒绝（那是它的判据）。
    pub fn start(
        &self,
        sink: EventSink,
        launch: &DshLaunch,
        session_id: &str,
        tools: Vec<Value>,
        entry: &str,
    ) -> Result<Value, String> {
        // **一个入口同时只有一个活会话**——同一个入口再起一个，说明上一个已经没人管了：
        // 页面重载会换会话 id（`DSH_BOOT_ID`），`dshStop` 又只停"被点名的那个会话"，
        // 于是旧进程成了**孤儿**。实测：重载几次就攒下 4 个 node 进程，每个都占着内存与一个桥端口。
        // 先把同入口的其它活会话收掉（主面板换会话、伴随窗换文件，本来也会走到这里）。
        let stale: Vec<String> = self
            .hosts
            .lock()
            .unwrap()
            .iter()
            .filter(|(sid, h)| sid.as_str() != session_id && h.is_running() && h.entry() == entry)
            .map(|(sid, _)| sid.clone())
            .collect();
        for sid in stale {
            self.stop(&sid);
        }

        let host = self.host_of(session_id);
        match host.start(sink, launch, session_id, tools, entry) {
            Ok(v) => Ok(v),
            Err(e) => {
                // 起不来就别在表里留一个空壳（下次调用会误以为它在跑）
                self.hosts.lock().unwrap().remove(session_id);
                Err(e)
            }
        }
    }

    pub fn prompt(&self, session_id: &str, text: &str) -> Result<Value, String> {
        self.host_of(session_id).prompt(session_id, text)
    }

    pub fn cancel(&self, session_id: &str) -> Result<(), String> {
        self.host_of(session_id).cancel(session_id)
    }

    /// 回一次工具调用。**按 sessionId 找到那个宿主**——id 在各自宿主内自增，光凭 id 会回错人。
    pub fn reply_tool(&self, session_id: &str, id: u64, reply: ToolReply) -> Result<(), String> {
        self.host_of(session_id).reply_tool(id, reply)
    }

    /// 回一次审批（用户在弹窗上选完）。同样**按 sessionId 定位宿主**。
    pub fn reply_approval(&self, session_id: &str, id: u64, outcome: String) -> Result<(), String> {
        self.host_of(session_id).reply_approval(id, outcome)
    }

    /// 停掉**一个**会话（主面板换会话、伴随窗关闭）。
    pub fn stop(&self, session_id: &str) {
        if let Some(host) = self.hosts.lock().unwrap().remove(session_id) {
            host.stop();
        }
    }

    /// 停掉全部（应用退出）。
    pub fn stop_all(&self) {
        for (_, host) in self.hosts.lock().unwrap().drain() {
            host.stop();
        }
    }

    pub fn status(&self, session_id: &str) -> (bool, bool) {
        let host = self.hosts.lock().unwrap().get(session_id).map(Arc::clone);
        match host {
            Some(h) => (h.is_running(), h.plugin_connected()),
            None => (false, false),
        }
    }

    /// 有哪些会话正开着（排障用）。
    pub fn running_sessions(&self) -> Vec<String> {
        self.hosts.lock().unwrap().iter().filter(|(_, h)| h.is_running()).map(|(k, _)| k.clone()).collect()
    }
}

/// 读一条 dsh 的 stderr 尾巴（初始化失败时把线索带出来，不然只剩一句"超时"）。
pub fn read_stderr_tail(path: &str, max: usize) -> String {
    let Ok(mut f) = std::fs::File::open(path) else { return String::new() };
    let mut buf = String::new();
    if f.read_to_string(&mut buf).is_err() {
        return String::new();
    }
    let start = buf.len().saturating_sub(max);
    buf[start..].to_string()
}


#[cfg(test)]
mod tests {
    use super::sanitize_for_filename;

    /// 会话 id 里的 `:` 与 `/` 在 Windows 上是**非法文件名**——伴随窗的 id 长这样
    /// （`companion:<路径>`），实测就是栽在这上面。
    #[test]
    fn 会话_id_要能当文件名() {
        let out = sanitize_for_filename("companion:E:/SheetPilotData/x.xlsx");
        assert!(
            !out.contains(':') && !out.contains('/') && !out.contains('\\'),
            "还有非法字符: {out}"
        );
    }

    /// 洗成同名会撞（`a:b` 与 `a/b` 都变 `a_b`），撞了就会让后起的会话**读到别人的描述符**。
    #[test]
    fn 洗成同名的不许撞() {
        assert_ne!(sanitize_for_filename("a:b"), sanitize_for_filename("a/b"));
    }

    /// 超长路径要截断（伴随窗的 id 里带着整条文件路径），但截断后仍要唯一。
    #[test]
    fn 超长会话_id_截断后仍唯一() {
        let long = "companion:E:/".to_string() + &"深/".repeat(200) + "a.xlsx";
        let other = "companion:E:/".to_string() + &"深/".repeat(200) + "b.xlsx";
        let a = sanitize_for_filename(&long);
        assert!(a.len() < 80, "太长了: {}", a.len());
        assert_ne!(a, sanitize_for_filename(&other));
    }
}
