//! 主线程看门狗 —— **把「白屏卡死」的判据搬进进程自己**。
//!
//! 背景（2026-10-05，一天三次）：现象是**页面照样渲染、系统消息也有回应、CPU 为 0、没有 panic、
//! 没有对话框**，但**所有 Tauri IPC（同步与异步都算）全部无响应**。连"命令到底有没有到达 Rust"
//! 都只能靠在页面里调一个会写文件的命令、再去盘上看有没有那个文件来判（实测：没落盘 ⇒ 消息
//! 压根没到）。从进程外面（CDP、窗口枚举、线程等待态）都定位不到卡在哪一帧。
//!
//! 于是把判据写在这里，三个东西：
//!
//! | 落点 | 谁写 | 判据 |
//! |---|---|---|
//! | `main-thread-hb.log` | **主线程**（由后台线程每 2s 派发一次 `run_on_main_thread`） | 文件不前进 ⇒ 主线程已不再处理事件；时间戳即卡死时刻 |
//! | 同上，追加 `★ 主线程卡死` 行 | 后台线程 | 心跳超过 `WEDGE_MS` 没动就自己写一行，**不用人去推断** |
//! | `cmd.log` | 各命令自己（见 `commands.rs`） | 与心跳对照 ⇒ 卡死发生在**哪个命令**里 |
//!
//! 两个文件都落在**默认数据目录**（与 `crash.log` 同处，永不随 paths.json 移动）。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

/// 心跳间隔。够密（2s 粒度能定位到"哪一句话卡住"），又不至于天天刷盘。
const BEAT_MS: u64 = 2_000;
/// 超过这么久没心跳就判定主线程卡死。给足余量：正常的一次重活（大文件导入）也不该堵住 2s 的派发。
const WEDGE_MS: u64 = 10_000;
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 起看门狗。`dir` = 默认数据目录（`AppState::default_data_dir`）。
pub fn spawn(app: tauri::AppHandle, dir: PathBuf) {
    let hb_path = dir.join("main-thread-hb.log");
    // 主线程最后一次心跳的时刻（只有主线程写）
    let ack = Arc::new(AtomicU64::new(now_ms()));
    // 已经写过「卡死」行没有（恢复后要重置，否则第二次卡死不写）
    let wedged = Arc::new(AtomicBool::new(false));

    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(BEAT_MS));

        // ① 请主线程写一次心跳。`run_on_main_thread` 只是投递，所以**时间戳必须在闭包里取**——
        //    投递成功不代表执行了；只有文件真的前进才证明主线程在跑。
        let (ack2, hb2) = (ack.clone(), hb_path.clone());
        let _ = app.run_on_main_thread(move || {
            let t = now_ms();
            ack2.store(t, Ordering::Relaxed);
            let _ = std::fs::write(&hb2, format!("{t}\n"));
        });

        // ② 判卡死：心跳停住而本线程还活着 ⇒ 卡的是主线程。
        let lag = now_ms().saturating_sub(ack.load(Ordering::Relaxed));
        if lag > WEDGE_MS {
            if !wedged.swap(true, Ordering::Relaxed) {
                let line = format!(
                    "★ 主线程卡死：已 {}s 没有心跳（最后心跳 epoch_ms={}）。\
                     对照 cmd.log 最后一行可知卡在哪个命令里；本行由后台线程写。\n",
                    lag / 1000,
                    ack.load(Ordering::Relaxed)
                );
                let mut cur = std::fs::read_to_string(&hb_path).unwrap_or_default();
                cur.push_str(&line);
                let _ = std::fs::write(&hb_path, cur);
                eprintln!("[watchdog] {line}");
            }
        } else if wedged.swap(false, Ordering::Relaxed) {
            // 恢复了：把上一轮的「卡死」行清掉，免得下次误读
            let _ = std::fs::write(&hb_path, format!("{}\n", ack.load(Ordering::Relaxed)));
        }
    });
}
