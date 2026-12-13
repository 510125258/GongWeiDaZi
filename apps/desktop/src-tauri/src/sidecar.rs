use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use tauri::Emitter;

/// CREATE_NO_WINDOW：从 GUI app spawn 控制台子进程（python/taskkill）时不弹命令行窗口
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Python 计算 sidecar（office-service）生命周期：spawn / 健康探活 / stop / 自愈。
/// dev 用仓库内 python-win-x64 + office_service；打包后路径由资源目录注入。
pub struct Sidecar {
    pub child: Mutex<Option<Child>>,
    /// Job Object 句柄（Windows，存 usize 保证 Send）：sidecar 挂入带 KILL_ON_JOB_CLOSE 的 job，
    /// 主进程退出（含崩溃/被强杀）时 OS 强制杀 sidecar，防孤儿残留锁 .pyd。
    pub job: Mutex<Option<usize>>,
    pub python_bin: String,
    pub office_service_dir: String,
    pub data_dir: String,
    pub port: u16,
    /// 独立 office-runtime 的 `node.exe` 与 `app/` —— 侧车**要调 LibreOffice 引擎**
    /// （`.doc/.xls/.ppt` → 带 X、Office → PDF）就得知道它们在哪，而它自己不该去猜
    /// （那是 Rust 侧解析出来的）。没装运行时就给 None：那个 op 会明确报"没有随包运行时"，
    /// 而不是拿个坏路径去炸。
    pub office_node: Option<String>,
    pub office_app_dir: Option<String>,
    /// supervisor 停止信号：应用退出（RunEvent::Exit）置位，后台自愈线程下一轮 poll 退出
    pub stop_flag: Arc<AtomicBool>,
    /// 是否「被主动要求运行」：懒启动下 setup 不再拉起，首次用到文件/office 时由前端
    /// `sidecar_start` 置真，`stop()` 置假。supervisor **只在此为真时才探活自愈**——
    /// 否则「从未启动」会被它当成连续不健康，8s 后自作主张把 python 拉起来，懒启动失效。
    pub desired: AtomicBool,
}

impl Sidecar {
    pub fn start(&self) -> Result<(), String> {
        // 表达「要它跑」的意图：supervisor 只据此判断是否需要探活自愈
        self.desired.store(true, Ordering::Relaxed);
        // 已死但未回收的句柄会被下方「已在跑」早退挡住，死进程就永远拉不起来
        self.reap_exited();
        // embeddable python 的 ._pth 忽略 cwd/PYTHONPATH → 显式把 office_service 目录插进 sys.path 再 run_module
        // raw string r'...' 下反斜杠是字面量，无需转义
        let bootstrap = format!(
            "import sys; sys.path.insert(0, r'{}'); import runpy; runpy.run_module('office_service', run_name='__main__')",
            self.office_service_dir
        );
        // sidecar 输出落盘（data_dir/sidecar.log，append+create）：启动/运行期错误不再只进 Windows
        // 事件日志或隐式丢弃——排障直接看数据目录下日志文件
        let log_path = format!("{}\\sidecar.log", self.data_dir);
        let log_file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| format!("打开 sidecar 日志失败: {e}"))?;
        let log_file_err = log_file
            .try_clone()
            .map_err(|e| format!("克隆 sidecar 日志句柄失败: {e}"))?;
        eprintln!(
            "[sidecar] spawn python_bin={} service_dir={} log={}",
            self.python_bin, self.office_service_dir, log_path
        );
        let mut cmd = Command::new(&self.python_bin);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        // 「查在跑 → spawn → 存句柄」全程持锁：懒启动后 sidecar_start 可能并发到来
        // （前端 ensureSidecar 与 supervisor 自愈同时触发），不互斥会各起一个 python，
        // 后者覆盖句柄、前者成野进程并抢占端口
        let mut child_slot = self.child.lock().unwrap();
        if child_slot.is_some() {
            return Ok(()); // 已在跑
        }
        let c = cmd
            .args(["-c", &bootstrap])
            .env("OFFICE_HOST", "localhost")
            .env("OFFICE_PORT", self.port.to_string())
            .env("OFFICE_SHARE_DIR", format!("{}\\office-share", self.data_dir))
            // 报表「新建数据源」要拿**项目目录里的源文件**去灌 DuckDB；`datasets.py` 用
            // `_within(src, PROJECTS_FILES_DIR)` 把关，而那个 `_within` 是 **fail-closed**：
            // 变量缺失/为空 ⇒ 一律 `PATH_DENIED`。所以这一行不是可选项。
            //
            // 🔴 2026-10-09 真机逮到过：第 5 期侧车瘦身（`c7949e0`）把这一行连同那批 Python 模块一起删了，
            // 恢复编辑器时（`d8d2178`）模块搬了回来、**这一行漏了** —— 于是「加数据源」对着
            // 明明存在的项目文件报 `PATH_DENIED`，错里只有文件名与那四个词，看不出是宿主没递环境变量。
            // 与 `lib.rs` 里 `data_dir.join("projects-files")` 必须是**同一个根**（那边还负责建目录），
            // 换目录结构时两处一起改。
            .env("PROJECTS_FILES_DIR", format!("{}\\projects-files", self.data_dir))
            // 转换用的随包引擎路径（未装运行时就是空串；op 里会明确报"没有随包运行时"）
            .env("OFFICE_LO_NODE", self.office_node.clone().unwrap_or_default())
            .env("OFFICE_LO_APP_DIR", self.office_app_dir.clone().unwrap_or_default())
            .stdout(Stdio::from(log_file))
            .stderr(Stdio::from(log_file_err))
            .spawn()
            .map_err(|e| format!("spawn sidecar 失败: {e}"))?;
        #[cfg(windows)]
        let raw_handle = {
            use std::os::windows::io::AsRawHandle;
            c.as_raw_handle()
        };
        *child_slot = Some(c);
        drop(child_slot);
        #[cfg(windows)]
        {
            // 挂 Job Object：主进程退出（任何方式）→ OS 杀 sidecar（含其子进程树）
            self.attach_kill_on_job_close(raw_handle);
        }
        Ok(())
    }

    /// 把 sidecar 进程挂入「关闭即杀」的 Job Object。失败不阻塞（有 stop/taskkill 兜底）。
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
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .is_err()
            {
                let _ = CloseHandle(job);
                return;
            }
            if AssignProcessToJobObject(job, HANDLE(raw_handle)).is_err() {
                let _ = CloseHandle(job);
                return;
            }
            // 持有 job 句柄（usize）直至进程退出（stop 时显式关闭）→ 退出即杀全部 job 内进程
            *self.job.lock().unwrap() = Some(job.0 as usize);
        }
    }

    /// TCP 探活（office 服务端口可达即健康）
    pub fn is_healthy(&self) -> bool {
        TcpStream::connect(("127.0.0.1", self.port)).is_ok()
    }

    pub fn wait_healthy(&self, timeout_ms: u64) -> Result<(), String> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
        while std::time::Instant::now() < deadline {
            if self.is_healthy() {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        Err("sidecar 未在超时内就绪".into())
    }

    pub fn stop(&self) {
        // 撤回「要它跑」的意图：supervisor 随即停止自愈，不会把它再拉回来
        // （应用退出 / 装更新前 / 迁数据目录前，三处语义一致）
        self.desired.store(false, Ordering::Relaxed);
        if let Some(mut c) = self.child.lock().unwrap().take() {
            #[cfg(windows)]
            {
                // 杀进程树（含沙箱子进程）；CREATE_NO_WINDOW 不弹命令行
                let pid = c.id();
                let mut k = Command::new("taskkill");
                k.creation_flags(CREATE_NO_WINDOW);
                let _ = k
                    .args(["/F", "/T", "/PID", &pid.to_string()])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .and_then(|mut p| p.wait()); // 等 taskkill 结束，避免主进程先退出而没杀干净
            }
            #[cfg(not(windows))]
            {
                let _ = c.kill();
            }
            let _ = c.wait();
        }
        #[cfg(windows)]
        {
            // 关闭 job 句柄 → KILL_ON_JOB_CLOSE 兜底（含 taskkill 漏网的树外子进程）
            if let Some(handle) = self.job.lock().unwrap().take() {
                unsafe {
                    let _ = windows::Win32::Foundation::CloseHandle(windows::Win32::Foundation::HANDLE(handle as *mut std::ffi::c_void));
                }
            }
        }
    }

    /// 回收已退出的子进程：try_wait 命中即清除句柄，返回是否发生了回收。
    /// 不清掉死句柄的话，start() 会被上方「已在跑」早退挡住，死进程无法被拉起自愈。
    pub fn reap_exited(&self) -> bool {
        let exited = match self.child.lock().unwrap().as_mut() {
            Some(c) => c.try_wait().unwrap_or(None).is_some(),
            None => false,
        };
        if exited {
            *self.child.lock().unwrap() = None;
        }
        exited
    }

    /// 置 supervisor 停止信号（应用退出调用；后台线程下一轮 poll 退出）
    pub fn request_stop(&self) {
        self.stop_flag.store(true, Ordering::Relaxed);
    }

    /// 后台自愈线程（lib.rs setup 起一次）：1s 轮询——
    ///  0) 未经 `start()` 主动要求运行（懒启动下端口本就是关的）→ 完全不动，见下；
    ///  1) 子进程退出 → 回收句柄 + emit sidecar-exited（前端可据此在下次请求前主动 ensureSidecar）；
    ///  2) 连续不健康超阈值 → stop()+start() 重启 + emit sidecar-restarting；
    ///  3) 重启达上限（防非瞬态死因反复拉起空耗）→ 停并 emit sidecar-failed 上报。
    /// 线程随进程退出自然消亡；RunEvent::Exit 置 stop_flag 提前退出避免与 stop() 竞态。
    pub fn spawn_supervisor(me: Arc<Self>, app: tauri::AppHandle) {
        std::thread::spawn(move || {
            let mut consec_unhealthy = 0u32;
            let mut restarts = 0u32;
            let mut healthy_streak = 0u32;
            const POLL_MS: u64 = 1_000;
            // 连续 ~8s 不健康才重启：覆盖 python 冷启动窗口，避免误杀仍在启动的进程
            const THRESHOLD: u32 = 8;
            const CAP: u32 = 3;
            loop {
                if me.stop_flag.load(Ordering::Relaxed) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(POLL_MS));
                // 懒启动：setup 不再无条件拉起，只有前端真正用到文件/office 时才会 sidecar_start。
                // 未要求运行就一律不探活、不计数、不自愈——否则「从未启动」会被当成连续不健康，
                // 8s 后这里自作主张把 python 拉起来，懒启动等于没做。计数一并清零：
                // 之后重新要求运行时 CAP 预算是新的。
                if !me.desired.load(Ordering::Relaxed) {
                    consec_unhealthy = 0;
                    healthy_streak = 0;
                    restarts = 0;
                    continue;
                }
                if me.reap_exited() {
                    eprintln!("[sidecar] 进程已退出，句柄已清，等待自愈");
                    let _ = app.emit("sidecar-exited", ());
                }
                if me.is_healthy() {
                    consec_unhealthy = 0;
                    // 重启计数只在「持续健康」后才清零：瞬好瞬崩的进程也应累计到上限，否则永不停止
                    healthy_streak += 1;
                    if healthy_streak >= 3 {
                        restarts = 0;
                    }
                    continue;
                }
                healthy_streak = 0;
                consec_unhealthy += 1;
                if consec_unhealthy < THRESHOLD {
                    continue;
                }
                if restarts >= CAP {
                    if consec_unhealthy == THRESHOLD {
                        eprintln!("[sidecar] 连续 {CAP} 次自动重启仍不健康，已停止自愈，请重启应用或查 sidecar.log");
                        let _ = app.emit("sidecar-failed", ());
                    }
                    continue;
                }
                restarts += 1;
                consec_unhealthy = 0;
                eprintln!("[sidecar] 连续不健康 {THRESHOLD}s，自动重启（第 {restarts}/{CAP} 次）");
                let _ = app.emit("sidecar-restarting", ());
                // stop 清死句柄 + 杀残留（taskkill 树 / job 兜底）→ start 重新拉起
                me.stop();
                if let Err(e) = me.start() {
                    eprintln!("[sidecar] 重启失败: {e}");
                }
            }
        });
    }
}

impl Drop for Sidecar {
    /// 兜底：即使没走到 RunEvent::Exit，Drop（进程正常退出时 AppState 析构）也杀 sidecar。
    fn drop(&mut self) {
        self.stop();
    }
}
