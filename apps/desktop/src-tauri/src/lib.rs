mod commands;
mod config;
mod db;
mod docx_slice;
mod dsh;
mod fs;
mod machine_id;
mod ticket;
mod fullscreen;
mod paths;
mod print_pdf;
mod web_tools;
mod sidecar;
mod watchdog;

use commands::AppState;
use db::Db;
use sidecar::Sidecar;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // **关掉悬浮（自动隐藏）滚动条**（用户口径 2026-10-08：「滚动[条]要不能消失」）。
    //
    // Windows 11 默认开着「自动隐藏滚动条」⇒ WebView2 用**悬浮滚动条**：只在滚动那一瞬间浮出来，
    // 手一停就淡掉。更要命的是**悬浮模式下 Chromium 会把 `::-webkit-scrollbar` 那整套样式整片忽略**
    // —— 真机量过：给 `.pf-scroll` 写 8px 宽 + 一个纯红色探针，屏幕上一个像素都不出现
    // （`offsetWidth - clientWidth` 也恒为 0，说明那条"滚动条"根本没占位）。
    // 所以「自己画一条常驻的」这条路在悬浮模式下也走不通 ⇒ 只能在应用这一层把它关掉，
    // 让全应用的滚动条回到**常驻可见**的经典样式（此后 `::-webkit-scrollbar` 才作数）。
    //
    // ⚠️ **必须放在 Builder 之前**：WebView2 环境是建 Builder 时起的，之后再设就晚了
    //    （与下面机器指纹预热同一个道理）。
    // ⚠️ WebView2 只认**环境变量**这一条路（Tauri 没暴露 AdditionalBrowserArguments）。
    // 🔴 **是「追加」不是「覆盖」**：CDP 那个调试端口走的就是**同一个变量**
    //    （dev 配方里 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9222'`）——
    //    覆盖掉就等于把 dev 那套走查工具一起关了。
    // ⚠️ 三个特性名都写上：不同版本的 Chromium 管这件事的开关改过名
    //    （`FluentScrollbar` / `FluentOverlayScrollbar` 是 M121 之后那套"Windows 11 风格"），
    //    认不出来的名字会被忽略，不会报错。
    {
        const NO_OVERLAY: &str =
            "--disable-features=OverlayScrollbar,FluentOverlayScrollbar,FluentScrollbar";
        match std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
            Ok(v) if v.contains("OverlayScrollbar") => {} // 外面已经关过了，别重复
            Ok(v) => std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", format!("{v} {NO_OVERLAY}")),
            Err(_) => std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", NO_OVERLAY),
        }
    }

    let app = tauri::Builder::default()
        // 单实例：二次启动聚焦已运行的主窗，避免双开 DB/sidecar。
        // 放在最前，让重复实例尽早退出（不走到 DB/窗口初始化）。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let default_data_dir = app.path().app_data_dir().expect("无法获取应用数据目录");
            // 数据根：默认位置 paths.json 若配了自定义目录则用自定义（全新开始，旧数据不迁移）
            let custom = config::read_data_config(&default_data_dir);
            let mut data_dir = custom.clone().unwrap_or_else(|| default_data_dir.clone());
            std::fs::create_dir_all(&data_dir).ok();
            let files_dir = data_dir.join("projects-files");
            std::fs::create_dir_all(&files_dir).ok();

            // Rust panic hook：任何线程 panic（DB 打开失败、supervisor 线程等）都追加写默认数据目录 crash.log。
            // 打包态无可见控制台，崩溃线索落盘供排障；hooks 须最早装（本 setup 起所有 panic 都被捕获）。
            let crash_log = default_data_dir.join("crash.log");
            std::panic::set_hook(Box::new(move |info| {
                eprintln!("[fatal] panic: {info}");
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let line = format!("[{ts}] {info}\n");
                if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&crash_log) {
                    let _ = f.write_all(line.as_bytes());
                }
            }));

            // 启动清扫：上次会话被强杀（崩溃/断电）残留的 office-share/<runId> 孤儿产出目录 → 清掉收口垃圾。
            // 运行中 run 在上一会话进程已死，由前端 DB reconcile 判中断；其半成品目录不再被任何读端引用。
            // DATASETS_DIR 例外：数据集是跨会话的持久资产（重导才刷新），不是 run 的临时产出，清了等于每次启动丢光。
            // REPORT_JSON 分支留给**老版本**留下的目录：那时 run 目录里那份 report.json 是权威定义、run.reportPath 指着它，
            // 删了等于重启后预览与导出全部失效。现行版本的定义只存在项目树里，<runId>/ 下只有 out/ 这份渲染暂存，
            // 走整目录删除那条路（与其它 run 目录一致，不再累积）。
            const DATASETS_DIR: &str = "datasets";
            const REPORT_JSON: &str = "report.json";
            let office_share = data_dir.join("office-share");
            if let Ok(entries) = std::fs::read_dir(&office_share) {
                for e in entries.flatten() {
                    let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
                    if is_dir && e.file_name().to_str() != Some(DATASETS_DIR) {
                        let dir = e.path();
                        if dir.join(REPORT_JSON).is_file() {
                            let _ = std::fs::remove_dir_all(dir.join("out"));
                            continue;
                        }
                        let _ = std::fs::remove_dir_all(dir);
                    }
                }
            }
            std::fs::create_dir_all(office_share.join(DATASETS_DIR)).ok();

            // 启动清扫（二）：agent 工作区里**历史会话**的目录（2026-10-01 第 5 期判据 ④）。
            //
            // 每个会话一个 `<data_dir>/agent-work/gongweidazi-agent/<洗过的会话名>`，装着**用户文件的副本**
            // （备料时拷进去的那一份）+ 还没收工的中间产出。会话工作区跨应用重启续不上
            // （SDK 只会 create 不会 resume），所以启动这一刻它们**全都不属于活着的会话**——
            // 不扫就是每开一次会话永久多一份用户文件（实测这台机器半天已有 25 个目录）。
            //
            // 只删**够旧的**（14 天）：应用可能开着好几天、用户也可能真的隔一阵回来接着聊；
            // 而留着的代价是「上次跑出来的中间产出被当成本次产出重新收工」——所以不能只增不减。
            // 删不动就跳过（目录可能正被某个还活着的进程攥着），清扫失败绝不能拦住启动。
            const AGENT_WORK_STALE_DAYS: u64 = 14;
            let agent_work = data_dir.join("agent-work").join("gongweidazi-agent");
            if let Ok(entries) = std::fs::read_dir(&agent_work) {
                let cutoff = std::time::SystemTime::now()
                    - std::time::Duration::from_secs(AGENT_WORK_STALE_DAYS * 24 * 3600);
                for e in entries.flatten() {
                    if !e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        continue;
                    }
                    let old = e
                        .metadata()
                        .and_then(|m| m.modified())
                        .map(|t| t < cutoff)
                        .unwrap_or(false);
                    if old {
                        let _ = std::fs::remove_dir_all(e.path());
                    }
                }
            }

            // 换机恢复应用：stage_restore 已写 restore-pending.flag（内容 = 暂存路径）→ 启动时替换当前数据。
            // 替换前备份当前数据到 backup-before-restore-<ts>（失败可手动回滚）；数据在 <data_dir>/backup-before-restore-*。
            let restore_flag = data_dir.join("restore-pending.flag");
            if let Ok(flag_content) = std::fs::read_to_string(&restore_flag) {
                let pending = PathBuf::from(flag_content.trim());
                if pending.join("client.db").exists() {
                    let ts = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let bak = data_dir.join(format!("backup-before-restore-{ts}"));
                    std::fs::create_dir_all(&bak).ok();
                    for name in ["client.db", "client.db-wal", "client.db-shm"] {
                        let s = data_dir.join(name);
                        if s.exists() {
                            let _ = std::fs::copy(&s, bak.join(name));
                        }
                    }
                    for sub in ["projects-files", "file-versions"] {
                        let s = data_dir.join(sub);
                        if s.exists() {
                            let _ = commands::copy_dir_recursive(&s, &bak.join(sub));
                        }
                    }
                    // 替换当前数据
                    for sub in ["projects-files", "file-versions"] {
                        let _ = std::fs::remove_dir_all(data_dir.join(sub));
                    }
                    for name in ["client.db", "client.db-wal", "client.db-shm"] {
                        let _ = std::fs::remove_file(data_dir.join(name));
                    }
                    for name in ["client.db", "client.db-wal", "client.db-shm"] {
                        let s = pending.join(name);
                        if s.exists() {
                            let _ = std::fs::copy(&s, data_dir.join(name));
                        }
                    }
                    for sub in ["projects-files", "file-versions"] {
                        let s = pending.join(sub);
                        if s.exists() {
                            let _ = commands::copy_dir_recursive(&s, &data_dir.join(sub));
                        }
                    }
                    let _ = std::fs::remove_file(&restore_flag);
                    let _ = std::fs::remove_dir_all(&pending);
                    eprintln!("[restore] 已应用换机恢复数据（备份在 {})", bak.display());
                } else {
                    // 暂存数据已丢失 → 清 flag，跳过
                    let _ = std::fs::remove_file(&restore_flag);
                }
            }

            let db_path = data_dir.join("client.db");
            // 优雅回退：自定义目录不可用/DB 打不开（如移动盘拔掉）→ 本会话回退默认目录，不改配置
            let db = match Db::new(db_path.to_str().unwrap()) {
                Ok(db) => db,
                Err(e) if custom.is_some() && !config::paths_eq(&data_dir, &default_data_dir) => {
                    eprintln!("[data] 自定义数据目录不可用({e})，本会话回退默认目录");
                    data_dir = default_data_dir.clone();
                    std::fs::create_dir_all(&data_dir).ok();
                    Db::new(data_dir.join("client.db").to_str().unwrap())
                        .map_err(|e| format!("初始化 SQLite 失败: {e}"))?
                }
                Err(e) => panic!("初始化 SQLite 失败: {e}"),
            };

            // 清理迁移后旧目录残留的旧 client.db：活动库在 data_dir（已打开），
            // previous_data_dir 旧目录此时只剩被锁的旧库（搬移时删不掉），启动后补删
            if let Some(prev) = config::read_previous_data_dir(&default_data_dir) {
                let prev_path = std::path::PathBuf::from(&prev);
                if !config::paths_eq(&prev_path, &data_dir) {
                    for name in ["client.db", "client.db-wal", "client.db-shm"] {
                        let _ = std::fs::remove_file(prev_path.join(name));
                    }
                }
            }

            let (python_bin, office_service_dir, port) = resolve_sidecar_paths(app);
            let dsh_runtime = resolve_dsh_runtime(app);
            // 一眼看出这次跑的是哪套（排障时第一个要问的问题：dev 那套还是随包那套）
            match dsh_runtime.as_ref() {
                Some(rt) => eprintln!("[dsh] 用随包运行时：{}", rt.node_bin),
                None => eprintln!("[dsh] 随包运行时没装 → 走 dev 那套（PATH 里的 node + 仓库里的 CLI）"),
            }
            let office_runtime = resolve_office_runtime(app);
            match office_runtime.as_ref() {
                Some(rt) => eprintln!("[office-runtime] LibreOffice 转换引擎：{}", rt.node_bin),
                None => eprintln!("[office-runtime] 没装（Office→PDF / 旧格式预览会不可用）"),
            }
            let sidecar = Arc::new(Sidecar {
                child: Mutex::new(None),
                job: Mutex::new(None),
                python_bin,
                office_service_dir,
                data_dir: data_dir.to_str().unwrap().to_string(),
                port,
                // 侧车要用独立 LibreOffice 引擎（旧格式 → 带 X、Office → PDF），路径由这里解析、递进去
                office_node: office_runtime.as_ref().map(|r| r.node_bin.clone()),
                office_app_dir: office_runtime.as_ref().map(|r| r.app_dir.clone()),
                stop_flag: Arc::new(std::sync::atomic::AtomicBool::new(false)),
                desired: std::sync::atomic::AtomicBool::new(false),
            });
            // 计算 sidecar 懒启动：这里不拉（内置 python 317MB，起在 webview 启动的当口会抢 CPU/磁盘，
            // 且编排层装配期曾等它就绪 → 首屏内容被 python 冷启动卡住）。
            // 首次真正用到文件/office 时由前端 ensureSidecar → sidecar_start 拉起，自愈由 supervisor 负责。

            #[cfg(debug_assertions)]
            {
                // dev 下显式导航到 dev server：自动加载 devUrl 曾失效致空白/加载内嵌旧 frontendDist 产物。
                // 主窗带 devUrl 导航到根即可。
                if let Some(win) = app.get_webview_window("main") {
                    if let Ok(url) = "http://localhost:1420".parse() {
                        let _ = win.navigate(url);
                    }
                }
            }

            app.manage(AppState {
                db,
                sidecar: Arc::clone(&sidecar),
                // dsh 宿主（AI 底座那一侧）。懒启动：前端真正发起会话时才 dsh_start。
                dsh: Arc::new(sheetpilot_dsh_bridge::DshRegistry::new()),
                data_dir: data_dir.to_str().unwrap().to_string(),
                files_dir: files_dir.to_str().unwrap().to_string(),
                dsh_runtime,
                default_data_dir: default_data_dir.to_str().unwrap().to_string(),
                companion_ctx: Mutex::new(None),
            });

            // 主线程看门狗：把「白屏卡死」的判据搬进进程自己（心跳 / 卡死自述 / 命令日志），见 watchdog.rs。
            // 2026-10-05 一天三次卡死都是"页面在渲染、IPC 全死、CPU 为 0"——从外面猜不出来，所以让它自己说。
            crate::watchdog::spawn(app.handle().clone(), default_data_dir.clone());

            // 退出监听 + watchdog 自愈（sidecar.rs spawn_supervisor）：进程退出回收句柄 + emit
            // sidecar-exited；连续不健康自动重启（emit sidecar-restarting），重启达上限停止（emit sidecar-failed）
            Sidecar::spawn_supervisor(sidecar, app.handle().clone());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::hello,
            commands::open_url,
            commands::open_path,
            fullscreen::enter_borderless_fullscreen,
            fullscreen::exit_borderless_fullscreen,
            commands::http_fetch,
            commands::sidecar_start,
            commands::sidecar_healthy,
            commands::sidecar_wait_healthy,
            commands::notify_project_files_changed,
            commands::open_companion_window,
            commands::get_companion_context,
            commands::set_companion_context,
            commands::clear_companion_context,
            commands::companion_blank,
            commands::hide_companion_window,
            commands::db_create,
            commands::db_get,
            commands::db_update,
            commands::db_delete,
            commands::db_list,
            commands::db_increment,
            commands::fs_read_b64,
            commands::docx_preview_slice,
            commands::xlsx_preview_slice,
            commands::fs_write_b64,
            commands::fs_write_text,
            commands::fs_read_text,
            commands::fs_move,
            commands::fs_copy,
            commands::fs_delete,
            commands::fs_mkdir,
            commands::fs_exists,
            commands::fs_stat,
            commands::fs_list_dir,
            commands::paths,
            commands::get_data_path,
            commands::set_data_path,
            commands::export_all_data,
            commands::stage_restore,
            print_pdf::print_report_pdf,
            print_pdf::print_html_pdf,
            web_tools::web_snapshot,
            web_tools::web_open,
            dsh::dsh_start,
            dsh::dsh_prompt,
            dsh::dsh_cancel,
            dsh::dsh_tool_reply,
            dsh::dsh_approval_reply,
            dsh::dsh_stop,
            dsh::dsh_status,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // 应用退出：停掉 sidecar（杀进程树）
    app.run(|app_handle, event| {
        match event {
            tauri::RunEvent::Exit => {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    // 先置 supervisor 停止信号再 stop：自愈线程在下一轮 poll 退出，避免与 stop 竞态重拉
                    state.sidecar.request_stop();
                    state.sidecar.stop();
                    // dsh 同样收干净：关 stdin → EOF；taskkill 树 + Job Object 兜底
                    state.dsh.stop_all();
                }
            }
            // 关主窗 = 退出整个应用：避免残留后台进程锁住 sidecar 的 .pyd。
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } if label == "main" => {
                app_handle.exit(0);
            }
            _ => {}
        }
    });
}

/// dev 仓库根：从 exe 路径上溯（target/debug → … → 仓库根），或从 cwd 上溯；用存在性确认。
///
/// 判据落在 `apps/desktop/src-tauri/resources` 这一层（**不是**它里面那个 python 运行时）——
/// 打包机上两者都不存在；dev 里这一层必然在，而 python 运行时可能还没建。
fn dev_repo_root() -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        let mut p = exe;
        for _ in 0..6 {
            p.pop();
        }
        candidates.push(p); // exe 6 层上溯
    }
    if let Ok(cwd) = std::env::current_dir() {
        let mut p = cwd;
        for _ in 0..3 {
            p.pop();
        }
        candidates.push(p); // cwd 3 层上溯
    }
    candidates
        .into_iter()
        .find(|p| p.join("apps/desktop/src-tauri/resources").exists())
        .unwrap_or_default()
}

/// **独立 LibreOffice 运行时**（`<resources>/office-runtime`，用
/// `resources/scripts/setup-office-runtime.mjs` 产出）。
///
/// 只认 `node/node.exe` + `app/node_modules/@deepseek-ai/libreoffice-kit`
/// + Windows 原生引擎包。先看仓库（dev），再看资源目录（打包后）。
fn resolve_office_runtime(app: &tauri::App) -> Option<crate::paths::OfficeRuntimePaths> {
    let res_dir = app
        .path()
        .resource_dir()
        .map(|d| d.to_string_lossy().replace("\\\\?\\", ""))
        .unwrap_or_default();
    let repo_root = dev_repo_root();
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if !repo_root.as_os_str().is_empty() {
        candidates.push(repo_root.join("apps/desktop/src-tauri/resources/office-runtime"));
    }
    candidates.push(std::path::PathBuf::from(&res_dir).join("office-runtime"));
    for base in candidates {
        let node = base.join("node/node.exe");
        let app_dir = base.join("app");
        let kit = app_dir.join("node_modules/@deepseek-ai/libreoffice-kit/lib/index.js");
        let native = app_dir.join("node_modules/@deepseek-ai/libreoffice-kit-win32-x64");
        if !node.is_file() || !kit.is_file() || !native.is_dir() {
            continue;
        }
        return Some(crate::paths::OfficeRuntimePaths {
            node_bin: node.to_string_lossy().into_owned(),
            app_dir: app_dir.to_string_lossy().into_owned(),
        });
    }
    None
}

/// **随包 dsh 运行时**（`<resources>/dsh`，用 `resources/scripts/setup-dsh-runtime.mjs` 产出）。
///
/// 装过就返回它：node 自带（**不依赖系统 Node**），`app/` 是 dsh 的启动 cwd（模块解析的根）。
/// 没装就返回 None，调用方回落 dev 那套（PATH 里的 node + 仓库里的 dsh CLI）。
///
/// ⚠️ **先看仓库里的 `resources/dsh`，再看资源目录**：dev 下 exe 的资源目录是 `target/debug`，
///    先看资源目录会把 700 MB 的运行时当成"没装"（或逼着同步一份过去）。
fn resolve_dsh_runtime(app: &tauri::App) -> Option<crate::paths::DshRuntimePaths> {
    let res_dir = app
        .path()
        .resource_dir()
        .map(|d| d.to_string_lossy().replace("\\\\?\\", ""))
        .unwrap_or_default();
    // 仓库根可能探不到（装好的包在 %LOCALAPPDATA% 下）；空的不参与候选，避免相对路径意外命中。
    let repo_root = dev_repo_root();
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if !repo_root.as_os_str().is_empty() {
        candidates.push(repo_root.join("apps/desktop/src-tauri/resources/dsh"));
    }
    candidates.push(std::path::PathBuf::from(&res_dir).join("dsh"));
    for base in candidates {
        let node = base.join("node/node.exe");
        let app_dir = base.join("app");
        let cli = app_dir.join("node_modules/@deepseek-ai/dsh/lib/bin.js");
        if !node.is_file() || !cli.is_file() {
            continue;
        }
        return Some(crate::paths::DshRuntimePaths {
            node_bin: node.to_string_lossy().into_owned(),
            cli: cli.to_string_lossy().into_owned(),
            plugin: app_dir.join("plugin-host-bridge/index.js").to_string_lossy().into_owned(),
            plugin_model_tiers: app_dir.join("plugin-model-tiers/index.js").to_string_lossy().into_owned(),
            app_dir: app_dir.to_string_lossy().into_owned(),
        });
    }
    None
}

/// sidecar 路径解析：env 优先（dev 指仓库）→ Tauri 资源目录（打包后）→ dev 仓库（按 exe/工作目录探测）
fn resolve_sidecar_paths(app: &tauri::App) -> (String, String, u16) {
    let port: u16 = std::env::var("CLIENT_SIDECAR_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(3102);

    let repo_root = dev_repo_root();

    let env_or = |key: &str, fallback: PathBuf| -> String {
        std::env::var(key)
            .ok()
            .filter(|p| !p.is_empty())
            .unwrap_or_else(|| fallback.to_string_lossy().into_owned())
    };

    // 打包后资源目录（tauri.conf.json bundle.resources）——仅当里面真有 sidecar 文件才用
    // （debug 下 resource_dir=target/debug，无这些文件，须回退 dev 仓库）
    let res_dir = app
        .path()
        .resource_dir()
        .map(|d| d.to_string_lossy().replace("\\\\?\\", ""))
        .unwrap_or_default();
    let res_has_files = !res_dir.is_empty() && std::path::Path::new(&res_dir).join("bin/python-win-x64/python.exe").exists();
    let res = |rel: &str| PathBuf::from(&res_dir).join(rel);

    let python_bin = env_or(
        "CLIENT_PYTHON_BIN",
        if res_has_files {
            res("bin/python-win-x64/python.exe")
        } else {
            repo_root.join("apps/desktop/src-tauri/resources/bin/python-win-x64/python.exe")
        },
    );
    let office_service_dir = env_or(
        "CLIENT_OFFICE_SERVICE_DIR",
        if res_has_files {
            res("office-service")
        } else {
            repo_root.join("apps/desktop/src-tauri/resources/office-service")
        },
    );
    (python_bin, office_service_dir, port)
}
