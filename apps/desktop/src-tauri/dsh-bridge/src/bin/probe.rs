//! 探针：**真跑**一遍桥 + 插件 + dsh，不牵扯 Tauri 与前端 UI。
//!
//! 它扮演"WebView"那一侧：收事件、打印、遇到工具调用自己回话。
//! 用法（全部走环境变量，便于 shell：
//! ```sh
//! DSH_REPO=E:/deepseek-harness PATCH=F:/tmp/dsh-spike/plugin.patch.yml \
//! WORKSPACE=F:/tmp/dsh-spike/workspace DSH_HOME=F:/tmp/dsh-home-sheetpilot \
//! SESSION=probe-1 PROMPT='请调用 echo 工具' cargo run --bin dsh-probe
//! ```
//! ⚠️ 诊断一律 stderr：stdout 是 dsh 的协议流（虽然探针不共用它，但保持同规矩）。
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use sheetpilot_dsh_bridge::config::PatchConfig;
use sheetpilot_dsh_bridge::{DshHost, DshLaunch, ToolReply};

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

fn main() {
    let repo = env_or("DSH_REPO", "E:/deepseek-harness");
    // 离线验证用假端点；真跑时由调用方给平台的 /api/llm/v1 与 /api/llm/vision/v1
    let fake = env_or("FAKE_BASE", "http://127.0.0.1:8799/v1");
    let workspace = env_or("WORKSPACE", "F:/tmp/dsh-spike/workspace");
    let dsh_home = env_or("DSH_HOME", "F:/tmp/dsh-home-sheetpilot");
    let session = env_or("SESSION", "probe-1");
    let prompt_text = env_or("PROMPT", "请调用 echo 工具，参数 text 填「桥探针」。");

    // 事件出口：探针就是打印。真进程里这一层接的是 `app.emit`。
    let sink: sheetpilot_dsh_bridge::EventSink = Arc::new(|name: &str, payload: Value| {
        match name {
            "dsh-frame" => {
                let line = payload.get("line").and_then(Value::as_str).unwrap_or("");
                // 只打印我们关心的几类，别把 turn 全刷出来
                if line.contains("\"method\":\"session.status\"") {
                    RUNNING.store(line.contains("\"status\":\"running\""), std::sync::atomic::Ordering::Relaxed);
                    eprintln!("[probe] 状态: {}", &line[..line.len().min(160)]);
                } else if line.contains("\"type\":\"tool/call\"") {
                    eprintln!("[probe] 工具调用帧: {}", &line[..line.len().min(200)]);
                } else if line.contains("\"type\":\"turn/start\"")
                    || line.contains("\"type\":\"turn/end\"")
                    || line.contains("\"type\":\"assistant/message\"")
                    || line.contains("\"type\":\"step/start\"")
                {
                    // 多轮诊断要看清"这一轮的边界到底在哪"：turn/start 与 turn/end 各打一条
                    eprintln!("[probe] 事件: {}", &line[..line.len().min(260)]);
                } else if line.contains("SetNamedSecurityInfo")
                    || line.contains("\"isError\":true")
                    || line.contains("\"status\":\"error\"")
                {
                    // 沙箱授权失败长这样：它藏在 tool/result 帧里，上面那几条都盖不住，
                    // 漏掉就会把「命令全废」误读成「模型没调工具」。
                    let at = line.find("SetNamedSecurityInfo").unwrap_or(0);
                    // ⚠️ 帧里有中文：字节下标不能随便切，否则在 UTF-8 中间 panic（探针崩了会被误读成 dsh 挂了）
                    let bytes = line.as_bytes();
                    let mut from = at.saturating_sub(80);
                    while from > 0 && (bytes[from] & 0xC0) == 0x80 {
                        from -= 1;
                    }
                    let mut to = (at + 400).min(line.len());
                    while to < line.len() && (bytes[to] & 0xC0) == 0x80 {
                        to += 1;
                    }
                    eprintln!("[probe] 报错帧: {}", &line[from..to]);
                }
            }
            "dsh-stream" => {
                let f = payload.get("frame").cloned().unwrap_or(Value::Null);
                if f.get("type").and_then(Value::as_str) == Some("chunk") {
                    let c = f.get("chunk").cloned().unwrap_or(Value::Null);
                    if c.get("type").and_then(Value::as_str) == Some("text-delta") {
                        eprintln!("[probe] 流: {:?}", c.get("text").and_then(Value::as_str).unwrap_or(""));
                    }
                }
            }
            "dsh-tool-call" => {
                let id = payload.get("id").and_then(Value::as_u64).unwrap_or(0);
                // 取成 owned：下面要 move 进线程（借用 payload 的话活不到那么久）
                let name = payload.get("name").and_then(Value::as_str).unwrap_or("?").to_string();
                eprintln!("[probe] 工具调用 → {name}（id={id}），自动回话");
                // 扮演 WebView：真进程里这里会把工具交给客户端执行，再 dsh_tool_reply
                let host = HOST.get().expect("host").clone();
                std::thread::spawn(move || {
                    let _ = host.reply_tool(id, ToolReply {
                        ok: true,
                        markdown: format!("[probe] 已执行 {name}（桥+插件往返成功）"),
                    });
                });
            }
            other => eprintln!("[probe] 事件 {other}"),
        }
    });

    let host = Arc::new(DshHost::new());
    HOST.set(Arc::clone(&host)).ok();

    let launch = DshLaunch {
        program: "node".into(),
        // 基础参数**不含** --profile / --patch：那两个由 start() 拼（产品路径）
        base_args: vec!["--import".into(), "tsx/esm".into(), format!("{repo}/apps/cli/src/bin.ts")],
        cwd: workspace.clone(),
        process_cwd: repo.clone(), // dev：模块解析要靠仓库里的 node_modules
        dsh_home: dsh_home.clone(),
        provider: "sheetpilot".into(),
        model: "fake-model".into(), // 与下面 patch 里声明的目录逐字一致
        // 假端点用假 key；要对**真平台代理**时把 JWT 从这里灌进来（`FAKE_BASE` 指向 /api/llm/v1）
        env: std::collections::HashMap::from([(
            "FAKE_LLM_KEY".to_string(),
            env_or("FAKE_LLM_KEY", "spike-key"),
        )]),
        // 裁掉几个自带工具，验证"按入口裁"真的生效（探针只跑 echo，裁掉这些不影响它）
        builtin_tools: Some(sheetpilot_dsh_bridge::BuiltinToolFilter {
            allow: None,
            deny: Some(vec![
                "web_search".into(), "web_fetch".into(), "create_goal".into(),
                "get_goal".into(), "update_goal".into(), "todo_write".into(),
            ]),
        }),
        // 授权通行证：探针不经过产品那条校验（`requires_entitlement: false` = 不要求票，
        // 见 src/dsh.rs 的 assert_entitled）
        requires_entitlement: false,
        entitlement: None,
        // patch 由 start() 生成（产品路径）；离线验证把三条 base 都指向假端点
        patch: PatchConfig {
            agent_base_url: fake.clone(),
            vision_base_url: fake.clone(),
            image_base_url: fake.clone(),
            token_env: "FAKE_LLM_KEY".into(),
            plugin_path: format!("{}/packages/dsh-plugin-host-bridge/src/index.ts", env_or("REPO", "F:/SheetPilot")),
            agent_model: "fake-model".into(),
            vision_model: "fake-model".into(),
            image_model: "fake-model".into(),
            // 探针不挂随包技能/交付物工具（那是打包版才有的事），也不挂档位插件
            // （它要问平台的 `/api/llm/tiers`，探针跑的是假端点）
            skill_office_path: None,
            node_bin: None,
            present_tool_path: None,
            tiers_plugin_path: None,
            api_root: String::new(),
            // 探针走平台那条路（假端点），不直连
            direct: None,
        },
    };

    // 工具目录（真进程里由客户端给：单一真源在客户端）
    let tools = vec![
        json!({ "name": "echo", "description": "Echo the given text back.",
            "parameters": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] } }),
        json!({ "name": "confirm", "description": "把方案交给用户确认，等用户点「开始执行」后再继续。",
            "parameters": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] } }),
    ];

    eprintln!("[probe] 启动 dsh（repo={repo}）");
    match host.start(Arc::clone(&sink), &launch, &session, tools, &env_or("ENTRY", "main")) {
        Ok(v) => eprintln!("[probe] 握手 OK: {v}"),
        Err(e) => {
            eprintln!("[probe] 握手失败:\n{e}");
            std::process::exit(1);
        }
    }

    eprintln!("[probe] 等插件连上桥…");
    for _ in 0..40 {
        if host.plugin_connected() { break; }
        std::thread::sleep(Duration::from_millis(250));
    }
    eprintln!("[probe] 插件连接状态: {}", host.plugin_connected());

    // 多轮：`PROMPTS` 用 `||` 分隔。**同一个进程**连着发——这正是要验的那件事
    // （客户端那边"第二轮开始就没事件"的现象，先在这里复现/排除）。
    let prompts: Vec<String> = prompt_text.split("||").map(|s| s.trim().to_string()).collect();
    for (i, p) in prompts.iter().enumerate() {
        RUNNING.store(false, std::sync::atomic::Ordering::Relaxed);
        // ⚠️ 别用 `&p[..n]` 截中文：字节下标切在字符中间会 panic（这个文件里已经栽过一次）
        let head: String = p.chars().take(40).collect();
        eprintln!("[probe] ── 第 {} 轮 发话: {}", i + 1, head);
        match host.prompt(&session, p) {
            Ok(v) => eprintln!("[probe] 收据: {v}"),
            Err(e) => eprintln!("[probe] 发话失败: {e}"),
        }
        // 等这一轮结束：先看到 running，再看到 !running（客户端那条 `settle` 的判据）
        let mut saw_running = false;
        let mut waited = 0u64;
        loop {
            if RUNNING.load(std::sync::atomic::Ordering::Relaxed) {
                saw_running = true;
            } else if saw_running {
                break;
            }
            if waited > 180_000 {
                eprintln!("[probe] ⚠️ 第 {} 轮等 idle 超时（saw_running={}）", i + 1, saw_running);
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
            waited += 250;
        }
        eprintln!("[probe] ── 第 {} 轮结束（等了 {}ms，saw_running={}）", i + 1, waited, saw_running);
        std::thread::sleep(Duration::from_millis(800));
    }

    eprintln!("[probe] 收工");
    host.stop();
}

/// 工具回话线程要用它（探针里只有一个宿主，用全局省得绕）。
static HOST: std::sync::OnceLock<Arc<DshHost>> = std::sync::OnceLock::new();

/// 会话在不在跑（由帧驱动）——多轮之间靠它判"这一轮结束了没有"。
static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
