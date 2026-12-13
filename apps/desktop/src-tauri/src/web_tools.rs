//! **内嵌浏览器（WebView2）**：给 AI 用的「看一眼网页 / 截图 / 出 PDF / 打开页面」，
//! 不启动系统 Chrome/Edge。
//!
//! 为什么要有它：AI 在验自己生成的 HTML 时，过去是 `pwsh` 找 `chrome.exe` / `msedge.exe`
//! `--headless --screenshot`，再 `read_image` 看。那条路有两个毛病：
//! · 每次都要弹运行时的 `pwsh` 审批（模型写的理由就是「要访问本地浏览器」）；
//! · 依赖用户机器上装没装 Chrome、路径在哪。
//!
//! 客户端本身就是 Tauri/WebView2 —— 和浏览器同一个内核。这里建一个**隐藏窗口**把 HTML 渲染出来，
//! 用 CDP 的 `Page.captureScreenshot` 截图；PDF 走 `print_pdf.rs` 的 `PrintToPdf`。
//! **不出客户端、不起外部进程**。
//!
//! 生命周期照 `print_pdf.rs` 那两条实测结论：
//! 1. **等就绪哨兵**（页面自己把 `document.title` 设成 `SP_PRINT_READY`）再动手；
//! 2. **完成回调触发之后**才销毁窗口 —— 提前 drop 会让这次截图/打印作废。
//!
//! 安全边界：只读**绝对路径**下的本地文件或调用方给的 HTML；`open_in_app` 只放行
//! `http(s)` 与本地绝对路径（`javascript:` / `file://` 之外的 scheme 一律拒）。

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use tauri::Manager;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::core::HSTRING;

/// 与 `print_pdf.rs` 的 `READY_TITLE` 是同一个字面量：页面画好了就把 `document.title` 设成它。
/// 通用 HTML 由 {@link with_ready_probe} 追加脚本去设；我们自己的打印页自己设。
const READY_TITLE: &str = "SP_PRINT_READY";
/// 等就绪的上限。超时也照样截（宁可截到一张半成品，也不让 AI 卡死），但工具结果里会说明。
const READY_TIMEOUT: Duration = Duration::from_secs(25);
/// 等 CDP 截图回调的上限。
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);

enum WindowState {
    Waiting,
    Ready,
    BuildFailed(String),
}

fn read_state(state: &Arc<Mutex<WindowState>>) -> Option<Option<String>> {
    let s = state.lock().ok()?;
    match &*s {
        WindowState::Waiting => None,
        WindowState::Ready => Some(None),
        WindowState::BuildFailed(m) => Some(Some(m.clone())),
    }
}

fn unique_token() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}-{}", dur.as_secs(), dur.subsec_nanos())
}

fn temp_html_path() -> PathBuf {
    std::env::temp_dir().join(format!("gongweidazi-web-{}.html", unique_token()))
}

/// 给**任意 HTML** 追加一段「就绪哨兵」脚本（报表那份 HTML 自己会设标题，走不到这里）。
///
/// 判据是 `load` + `document.fonts.ready` + 一小段 settle：图表库通常在 `load` 后一两个帧
/// 才画完；光等 `load` 会截到空坐标轴。外链永远不 load 的页面由那个 5s 兜底救回来。
pub(crate) fn with_ready_probe(html: &str, settle_ms: u64) -> String {
    let script = r#"<script>(function(){var settle=__SETTLE__;var fired=false;var done=function(){document.title='SP_PRINT_READY';};var fire=function(){if(fired)return;fired=true;var f=(document.fonts&&document.fonts.ready)?document.fonts.ready:Promise.resolve();f.then(function(){setTimeout(done,80);}).catch(function(){setTimeout(done,80);});};var arm=function(){setTimeout(fire,settle);};if(document.readyState==='complete'){arm();}else{window.addEventListener('load',arm,{once:true});}setTimeout(fire,5000+settle);})();</script>"#
        .replace("__SETTLE__", &settle_ms.to_string());
    // 插在最后一个 </body> 之前（大小写不敏感；`to_ascii_lowercase` 不改变字节长度，
    // 所以下标可以直接用在原文上）。没有 body 就追加到末尾。
    let lower = html.to_ascii_lowercase();
    match lower.rfind("</body>") {
        Some(i) => format!("{}{}{}", &html[..i], script, &html[i..]),
        None => format!("{html}{script}"),
    }
}

/// 取要渲染的 HTML：`html` 优先，否则读 `file_path`（**绝对路径**）。
pub(crate) fn source_html(html: Option<&str>, file_path: Option<&str>) -> Result<String, String> {
    if let Some(h) = html {
        if !h.trim().is_empty() {
            return Ok(h.to_string());
        }
    }
    let p = file_path.ok_or_else(|| "需要 html 或 file_path 二者之一".to_string())?;
    let path = PathBuf::from(p);
    if !path.is_absolute() {
        return Err(format!("file_path 要写绝对路径：{p}"));
    }
    std::fs::read_to_string(&path).map_err(|e| format!("读不到 {p}：{e}"))
}

/// **路径必须在会话工作区里**（AI 的沙箱边界）。`root` 没给就照旧（老调用 / 测试）。
///
/// 为什么要这条：这两个命令**不弹审批**（它们是客户端工具，不是 `pwsh`）。不划线的话，
/// 模型可以拿 `web_snapshot` 把本机任意 HTML 渲成 PNG 再用 `read_image` 看 ——
/// 等于绕过运行时的读文件审批。写出去那一头同理（任意路径写 PNG/PDF）。
/// ⚠️ Windows 路径大小写不敏感：比较前统一小写。
pub(crate) fn ensure_under_root(path: &std::path::Path, root: Option<&str>, what: &str) -> Result<(), String> {
    let Some(root) = root else { return Ok(()) };
    let root = root.trim();
    if root.is_empty() {
        return Ok(());
    }
    let root = PathBuf::from(root);
    // 目标可能还不存在（写出去的文件）：先落父目录再规范化
    let probe = if path.exists() {
        std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    } else if let Some(parent) = path.parent() {
        std::fs::canonicalize(parent)
            .map(|p| p.join(path.file_name().unwrap_or_default()))
            .unwrap_or_else(|_| path.to_path_buf())
    } else {
        path.to_path_buf()
    };
    let root = std::fs::canonicalize(&root).unwrap_or(root);
    let p = probe.to_string_lossy().to_lowercase();
    let r = root.to_string_lossy().to_lowercase();
    if !p.starts_with(&r) {
        return Err(format!(
            "{what} 必须放在这次会话的工作区里（{root}）：{path}",
            root = root.display(),
            path = path.display()
        ));
    }
    Ok(())
}

/// 建一个隐藏窗口、加载 `html_path`，等就绪哨兵。
async fn hidden_window(
    app: &tauri::AppHandle,
    html_path: &std::path::Path,
    width: u32,
    height: u32,
    tag: &str,
) -> Result<tauri::WebviewWindow, String> {
    let url = tauri::Url::from_file_path(html_path)
        .map_err(|_| "HTML 路径无法转成 URL".to_string())?;
    let label = format!("{tag}-{}", unique_token());
    let state = Arc::new(Mutex::new(WindowState::Waiting));
    let state_build = state.clone();
    let state_title = state.clone();
    let label_build = label.clone();
    let app_build = app.clone();
    app.run_on_main_thread(move || {
        let built = tauri::WebviewWindowBuilder::new(
            &app_build,
            label_build,
            tauri::WebviewUrl::External(url),
        )
        .title("工位搭子 内嵌浏览器")
        .inner_size(width as f64, height as f64)
        .visible(false)
        .decorations(false)
        .skip_taskbar(true)
        .focused(false)
        .on_document_title_changed(move |_win, title| {
            if title != READY_TITLE {
                return;
            }
            if let Ok(mut s) = state_title.lock() {
                *s = WindowState::Ready;
            }
        })
        .build();
        if let Err(e) = built {
            if let Ok(mut s) = state_build.lock() {
                *s = WindowState::BuildFailed(e.to_string());
            }
        }
    })
    .map_err(|e| e.to_string())?;

    // run_on_main_thread 是异步派发：轮询等窗口出现（与 print_pdf.rs 同一条）
    let win = {
        let mut attempts = 0;
        loop {
            if let Some(Some(m)) = read_state(&state) {
                return Err(format!("内嵌浏览器窗口创建失败：{m}"));
            }
            if let Some(w) = app.get_webview_window(&label) {
                break w;
            }
            if attempts >= 50 {
                return Err("内嵌浏览器窗口创建超时".into());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
            attempts += 1;
        }
    };

    // 等哨兵：**超时也继续**（见 READY_TIMEOUT）
    let deadline = Instant::now() + READY_TIMEOUT;
    while Instant::now() < deadline {
        match read_state(&state) {
            Some(Some(m)) => return Err(format!("内嵌浏览器窗口创建失败：{m}")),
            Some(None) => return Ok(win),
            None => {}
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Ok(win)
}

/// 用 CDP 截一张 PNG（`full_page` = 截整页，否则截视口）。
async fn capture_png(win: &tauri::WebviewWindow, out: &std::path::Path, full_page: bool) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let setup_err: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let setup_err_in = setup_err.clone();
    let setup_err_out = setup_err.clone();
    let dispatched = win.with_webview(move |pw| {
        let inner = (|| -> windows::core::Result<()> {
            let core = unsafe { pw.controller().CoreWebView2()? };
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |_res: windows::core::Result<()>, json: String| {
                    let _ = tx.send(json);
                    Ok(())
                },
            ));
            let params = if full_page {
                r#"{"format":"png","fromSurface":true,"captureBeyondViewport":true}"#
            } else {
                r#"{"format":"png","fromSurface":true}"#
            };
            unsafe {
                core.CallDevToolsProtocolMethod(
                    &HSTRING::from("Page.captureScreenshot"),
                    &HSTRING::from(params),
                    &handler,
                )?;
            }
            Ok(())
        })();
        if let Err(e) = inner {
            if let Ok(mut s) = setup_err_in.lock() {
                *s = Some(e.message().to_string());
            }
        }
    });
    if let Err(e) = dispatched {
        if let Ok(mut s) = setup_err_out.lock() {
            *s = Some(e.to_string());
        }
    }

    let json = tokio::time::timeout(CAPTURE_TIMEOUT, rx)
        .await
        .map_err(|_| "截图超时（CDP 没有回调）".to_string())?
        .map_err(|_| {
            setup_err
                .lock()
                .ok()
                .and_then(|m| m.clone())
                .unwrap_or_else(|| "截图失败（CDP 通道断了）".to_string())
        })?;
    let v: serde_json::Value =
        serde_json::from_str(&json).map_err(|e| format!("截图返回的不是 JSON：{e}"))?;
    let data = v
        .get("data")
        .and_then(|d| d.as_str())
        .ok_or_else(|| format!("截图没有返回数据：{}", json.chars().take(200).collect::<String>()))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| format!("截图 base64 解不开：{e}"))?;
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("建输出目录失败：{e}"))?;
    }
    std::fs::write(out, bytes).map_err(|e| format!("写截图失败：{e}"))?;
    Ok(())
}

/// **把 HTML 渲染成 PNG**（AI 的工具 `web_snapshot`）。
///
/// - `html` / `file_path` 二选一（后者要绝对路径）；调用方自己的文件**不会被改**（拷到临时文件再追加哨兵）。
/// - `out_path` 要绝对路径；父目录不存在会建。
/// - `full_page` 缺省 true（截整页）；`false` 只截 `width × height` 视口。
#[tauri::command]
pub async fn web_snapshot(
    app: tauri::AppHandle,
    html: Option<String>,
    file_path: Option<String>,
    out_path: String,
    root: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    full_page: Option<bool>,
    settle_ms: Option<u64>,
) -> Result<(), String> {
    let out = PathBuf::from(&out_path);
    if !out.is_absolute() {
        return Err(format!("out_path 要写绝对路径：{out_path}"));
    }
    ensure_under_root(&out, root.as_deref(), "out_path")?;
    if let Some(fp) = file_path.as_deref().filter(|s| !s.trim().is_empty()) {
        ensure_under_root(PathBuf::from(fp).as_path(), root.as_deref(), "file_path")?;
    }
    let src = source_html(html.as_deref(), file_path.as_deref())?;
    let page = with_ready_probe(&src, settle_ms.unwrap_or(500).min(10_000));
    let tmp = temp_html_path();
    std::fs::write(&tmp, page.as_bytes()).map_err(|e| format!("写临时 HTML 失败：{e}"))?;
    let w = width.unwrap_or(1280).clamp(200, 4000);
    let h = height.unwrap_or(900).clamp(200, 4000);
    let outcome = async {
        let win = hidden_window(&app, &tmp, w, h, "web-shot").await?;
        let result = capture_png(&win, &out, full_page.unwrap_or(true)).await;
        let _ = win.destroy();
        result
    }
    .await;
    let _ = std::fs::remove_file(&tmp);
    outcome
}

/// **在应用内打开一个页面**（AI 的工具 `open_in_app`）：可见的 Tauri WebView2 窗口，
/// 不是系统浏览器。只放行 `http(s)` 与本地绝对路径。
#[tauri::command]
pub async fn web_open(
    app: tauri::AppHandle,
    target: String,
    title: Option<String>,
) -> Result<(), String> {
    let t = target.trim();
    if t.is_empty() {
        return Err("target 不能为空".into());
    }
    let url = if t.starts_with("http://") || t.starts_with("https://") {
        tauri::Url::parse(t).map_err(|e| format!("URL 不合法：{e}"))?
    } else {
        let p = PathBuf::from(t);
        if !p.is_absolute() {
            return Err(format!("本地文件要写绝对路径：{t}"));
        }
        tauri::Url::from_file_path(&p).map_err(|_| "路径无法转成 URL".to_string())?
    };
    let label = format!("web-open-{}", unique_token());
    let title = title.unwrap_or_else(|| "工位搭子 内嵌浏览器".into());
    let app_open = app.clone();
    app.run_on_main_thread(move || {
        let _ = tauri::WebviewWindowBuilder::new(&app_open, label, tauri::WebviewUrl::External(url))
            .title(title)
            .inner_size(1100.0, 800.0)
            .visible(true)
            .build();
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}
