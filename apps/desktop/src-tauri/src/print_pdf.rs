//! 报表 PDF 导出：把一段自包含 HTML 交给 WebView2 原生打印。
//!
//! 为什么是原生打印、而不是自己拼 PDF 字节：报表在客户端已经有两条同源的渲染路径
//! （HTML 快照 / PNG 长图），PDF 应当复用其中一条，而不是新造第三套排版。
//! `PrintToPdf` 直接吃 HTML 吐出**矢量文字、可选中可搜索、自动分页**的 PDF，
//! 且分页由引擎按 CSS 的流式规则做，我们只管给纸张和边距。
//!
//! 走 sidecar 是死路：`office_service` 的 `_rows_to_pdf`（PyMuPDF）只画扁平 rows 网格，
//! 报表的 ECharts 图在它那里根本不存在 —— 那样导出的 PDF 会丢掉全部图表。
//!
//! ## 两处反直觉的地方
//! 1. **必须等完成回调触发之后才能销毁窗口**。提前 drop 掉 webview 会让这次打印作废。
//! 2. **不能用 `wait_for_async_operation`**。它内部是带消息泵的阻塞等待，而 `with_webview`
//!    的闭包本身就跑在主线程上 —— 在那儿阻塞会把 UI 线程一起卡住。结果自己用 oneshot 回传。

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::Manager;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment6, ICoreWebView2PrintSettings, ICoreWebView2_7,
    COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
};
use webview2_com::PrintToPdfCompletedHandler;
use windows::core::{Interface, HSTRING};

/// 打印页就绪哨兵：与 `report-export.ts` 的 `PRINT_READY_TITLE` 是同一个字面量。
/// 打印页是纯静态的（图表是 data: URL，随文档一起解码），所以页面 `load` 就等于「整页画好了」。
/// 改这里要连 report-export.ts 一起改。
const READY_TITLE: &str = "SP_PRINT_READY";

/// **缺省纸型：A4 横**（英寸）。纸张/方向/边距/缩放**只在这一处定义** —— 打印页的 CSS 里刻意不写
/// `@page`，同一件事两处定义早晚会漂。
///
/// 注意是**短边给宽、长边给高**：WebView2 把 `SetPageWidth/Height` 当成**未旋转**的纸张，
/// 再按 `SetOrientation` 转过去。填成 11.69×8.27 的话朝向那一转会把两边换回来，
/// 结果是竖版 A4（实测 595×842pt）—— 与「横版」正好相反。
/// ⚠️ 它只是**缺省**：调用方可以传自己的纸型（`page_w_in` / `page_h_in`）。
/// 报表那条链不传 ⇒ 拿到的还是这一对，**逐位不变**；i 族画布按**当前设计的页面尺寸**传
/// （用户口径 2026-10-07：「DOCX/PDF 导出要根据当前设计页面大小导，不能写死」）。
const PAGE_SHORT_IN: f64 = 8.27;
const PAGE_LONG_IN: f64 = 11.69;
/// **零留白**：纸边到页底色之间只要留一条，那条就是**白**的 —— 可印区之外不画底色，把 `html`
/// 也铺上底色一样不画（实测）。于是整份导出会顶着一圈白边，与快照/长图那种「灰到边上、
/// 卡片离边 20px」是两回事。留白交回给页面自己的 `padding`（`report-export.ts` 的 PRINT_CSS），
/// 由它出那圈灰边。物理打印时打印机的不可印区会啃掉最外一圈灰，但卡片离边还有近 5mm。
const MARGIN_IN: f64 = 0.0;

/// 等就绪哨兵的上限。超时也照样打 —— 宁可少一两张图，也不让整次导出失败。
const READY_TIMEOUT: Duration = Duration::from_secs(15);
/// 等打印完成回调的上限（兜底：万一回调永不来，也不能把隐藏窗口永久挂着）。
const PRINT_TIMEOUT: Duration = Duration::from_secs(60);

/// 读一次窗口状态：`None`=还在等，`Some(None)`=就绪，`Some(Some(m))`=建窗失败（附原因）。
fn read_state(state: &Arc<Mutex<WindowState>>) -> Option<Option<String>> {
    let s = state.lock().ok()?;
    match &*s {
        WindowState::Waiting => None,
        WindowState::Ready => Some(None),
        WindowState::BuildFailed(m) => Some(Some(m.clone())),
    }
}

/// 窗口就绪状态。建窗失败要把原因带回 async 侧 —— 那种情况下窗口根本不存在，
/// 轮询只会超时，报「超时」对排查毫无帮助。
enum WindowState {
    Waiting,
    Ready,
    BuildFailed(String),
}

fn unique_token() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}-{}", dur.as_secs(), dur.subsec_nanos())
}

/// 临时打印页（`%TEMP%` 下，pid+时钟节拍保证与既有文件、与并发导出都不撞名）
fn temp_html_path() -> PathBuf {
    std::env::temp_dir().join(format!(
        "gongweidazi-print-{}-{}.html",
        std::process::id(),
        unique_token()
    ))
}

/// 想要的那张纸 → WebView2 要的「未旋转纸 + 朝向」。
///
/// 入参是**纸面的实际英寸尺寸**（就是画布上那一页），横竖由它自己决定 ——
/// 调用方不必判断朝向，也不必知道 WebView2 那条「先给未旋转的纸、再按朝向转」的规矩。
fn apply_print_settings(
    s: &ICoreWebView2PrintSettings,
    content_width_px: f64,
    page_w_in: f64,
    page_h_in: f64,
) -> windows::core::Result<()> {
    let landscape = page_w_in > page_h_in;
    let short = page_w_in.min(page_h_in);
    let long = page_w_in.max(page_h_in);
    // 可印**宽**：横版是长边、竖版是短边。缩放拿它去除视图宽 ——
    // 拿错了的症状是「竖版导出件左右各空一大条」（内容被按长边缩了）。
    let printable_w_in = if landscape { long } else { short };
    unsafe {
        s.SetPageWidth(short)?;
        s.SetPageHeight(long)?;
        s.SetOrientation(if landscape {
            COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
        } else {
            COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
        })?;
        s.SetMarginTop(MARGIN_IN)?;
        s.SetMarginBottom(MARGIN_IN)?;
        s.SetMarginLeft(MARGIN_IN)?;
        s.SetMarginRight(MARGIN_IN)?;
        // 卡片底色与表头底色：**默认 false**，不设的话 PDF 是白底黑框，卡片感全丢
        s.SetShouldPrintBackgrounds(true)?;
        // 页眉页脚（URL/日期/页码）不是我们要的东西
        s.SetShouldPrintHeaderAndFooter(false)?;
        // 可印宽 ÷ 视图宽：把视图等比缩进纸内（A4 横版 ≈ 0.92×）。视图宽 = 12 列栅格（1180）
        // + 两侧各 20px 的页面底色灰边，由 JS 侧传入（report-chart.ts 的 IMAGE_W），
        // 这里不重复那个魔数。灰边是「卡片的外边距」——只给纸的留白是不够的，纸的留白是白的。
        s.SetScaleFactor((printable_w_in - 2.0 * MARGIN_IN) / (content_width_px / 96.0))?;
    }
    Ok(())
}

/// 把自包含 HTML 打成 PDF（目标路径由调用方（保存框）选定）。
#[tauri::command]
// `page_w_in` / `page_h_in`：纸面宽高（英寸）。**不传就是缺省的 A4 横**（报表那条链不传，
// 行为逐位不变）；i 族画布传它当前设计的页面尺寸 ⇒ 导出件与画布上是同一张纸。
pub async fn print_report_pdf(
    app: tauri::AppHandle,
    html: String,
    pdf_path: String,
    content_width_px: f64,
    page_w_in: Option<f64>,
    page_h_in: Option<f64>,
) -> Result<(), String> {
    let page_w_in = page_w_in.filter(|v| *v > 0.0).unwrap_or(PAGE_LONG_IN);
    let page_h_in = page_h_in.filter(|v| *v > 0.0).unwrap_or(PAGE_SHORT_IN);
    let tmp = temp_html_path();
    std::fs::write(&tmp, html.as_bytes()).map_err(|e| e.to_string())?;

    let result = render_pdf(
        &app,
        &tmp,
        &pdf_path,
        content_width_px,
        page_w_in,
        page_h_in,
    )
    .await;

    // 临时 HTML 无论成败都清掉；PDF 本身由 WebView2 直接写到 pdf_path，这里不碰。
    let _ = std::fs::remove_file(&tmp);
    result
}

/// **任意 HTML → PDF**（AI 的工具 `web_pdf`）：与 `print_report_pdf` 同一条渲染路，
/// 只是调用方给的是**通用 HTML**（没有报表那份 `SP_PRINT_READY` 哨兵）——
/// 这里先给 HTML 追加一段就绪探针（`web_tools::with_ready_probe`），再走同一个 `render_pdf`。
#[tauri::command]
pub async fn print_html_pdf(
    app: tauri::AppHandle,
    html: Option<String>,
    file_path: Option<String>,
    pdf_path: String,
    root: Option<String>,
    content_width_px: Option<f64>,
    page_w_in: Option<f64>,
    page_h_in: Option<f64>,
    settle_ms: Option<u64>,
) -> Result<(), String> {
    let page_w_in = page_w_in.filter(|v| *v > 0.0).unwrap_or(PAGE_LONG_IN);
    let page_h_in = page_h_in.filter(|v| *v > 0.0).unwrap_or(PAGE_SHORT_IN);
    let content_width_px = content_width_px.filter(|v| *v > 0.0).unwrap_or(1228.0);
    let pdf = std::path::PathBuf::from(&pdf_path);
    if !pdf.is_absolute() {
        return Err(format!("out_path 要写绝对路径：{pdf_path}"));
    }
    crate::web_tools::ensure_under_root(&pdf, root.as_deref(), "out_path")?;
    if let Some(fp) = file_path.as_deref().filter(|s| !s.trim().is_empty()) {
        crate::web_tools::ensure_under_root(std::path::PathBuf::from(fp).as_path(), root.as_deref(), "file_path")?;
    }
    let src = crate::web_tools::source_html(html.as_deref(), file_path.as_deref())?;
    let html = crate::web_tools::with_ready_probe(&src, settle_ms.unwrap_or(500).min(10_000));
    let tmp = temp_html_path();
    std::fs::write(&tmp, html.as_bytes()).map_err(|e| e.to_string())?;
    let result = render_pdf(&app, &tmp, &pdf_path, content_width_px, page_w_in, page_h_in).await;
    let _ = std::fs::remove_file(&tmp);
    result
}

async fn render_pdf(
    app: &tauri::AppHandle,
    html_path: &std::path::Path,
    pdf_path: &str,
    content_width_px: f64,
    page_w_in: f64,
    page_h_in: f64,
) -> Result<(), String> {
    let url = tauri::Url::from_file_path(html_path)
        .map_err(|_| "临时 HTML 路径无法转成 URL".to_string())?;
    let label = format!("print-{}", unique_token());

    let state = Arc::new(Mutex::new(WindowState::Waiting));
    let state_build = state.clone();
    let state_title = state.clone();
    let label_build = label.clone();
    let app_build = app.clone();
    app.run_on_main_thread(move || {
        // 真·隐藏窗口：打印页零脚本、图表是位图，不依赖 rAF 也不依赖可见性
        let built = tauri::WebviewWindowBuilder::new(
            &app_build,
            label_build,
            tauri::WebviewUrl::External(url),
        )
        .title("工位搭子 打印")
        .inner_size(1228.0, 900.0)
        .visible(false)
        .decorations(false)
        .skip_taskbar(true)
        .focused(false)
        // Tauri 不会把 document.title 自动同步到窗口标题，必须自己接这个事件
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

    // run_on_main_thread 是异步派发，窗口不是立刻就在 —— 轮询等它出现。
    // 建窗失败则根本不会有窗口，同一轮里一并看掉，否则只会报「超时」，对排查毫无帮助。
    let win = {
        let mut attempts = 0;
        loop {
            if let Some(Some(m)) = read_state(&state) {
                return Err(format!("打印窗口创建失败：{m}"));
            }
            if let Some(w) = app.get_webview_window(&label) {
                break w;
            }
            if attempts >= 50 {
                return Err("打印窗口创建超时".into());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
            attempts += 1;
        }
    };

    // 所有早退路径都要收掉窗口（下面 each 分支里 win 已被借用，故用闭包统一收尾）
    let outcome = run_print(
        &win,
        pdf_path,
        content_width_px,
        page_w_in,
        page_h_in,
        &state,
    )
    .await;
    // 完成回调已触发（或已超时/已失败），此刻销毁窗口才是安全的
    let _ = win.destroy();
    outcome
}

/// ⚠️ `page_w_in` / `page_h_in` 必须**一路带到 `apply_print_settings`**：
/// 它们只在这一层用得到（设置打印纸），但设置是在 `with_webview` 的闭包里做的 ——
/// 少传一层就是「编辑器和运行期都看不出问题」的那种错：编译不过（E0425），
/// 而看代码时那两行长得像是有出处的（`render_pdf` 里同名）。
async fn run_print(
    win: &tauri::WebviewWindow,
    pdf_path: &str,
    content_width_px: f64,
    page_w_in: f64,
    page_h_in: f64,
    state: &Arc<Mutex<WindowState>>,
) -> Result<(), String> {
    // 等哨兵：超时也继续（见 READY_TIMEOUT 注释）
    let deadline = Instant::now() + READY_TIMEOUT;
    loop {
        match read_state(state) {
            Some(Some(m)) => return Err(format!("打印窗口创建失败：{m}")),
            Some(None) => break,
            None => {}
        }
        if Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    // 派发失败/COM 装配失败时 tx 会被 drop，rx 于是报错 —— 真正的原因存在这里带回去
    let setup_err: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let setup_err_in = setup_err.clone();
    let path = pdf_path.to_string();

    win.with_webview(move |pw| {
        let inner = (|| -> windows::core::Result<()> {
            unsafe {
                let env6: ICoreWebView2Environment6 = pw.environment().cast()?;
                let settings = env6.CreatePrintSettings()?;
                apply_print_settings(&settings, content_width_px, page_w_in, page_h_in)?;
                let core7: ICoreWebView2_7 = pw.controller().CoreWebView2()?.cast()?;
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |res, ok| {
                    let msg = match res {
                        Err(e) => Some(e.message().to_string()),
                        Ok(()) if !ok => Some("WebView2 未能生成 PDF".to_string()),
                        Ok(()) => None,
                    };
                    let _ = tx.send(msg);
                    Ok(())
                }));
                core7.PrintToPdf(&HSTRING::from(path.as_str()), &settings, &handler)?;
            }
            Ok(())
        })();
        if let Err(e) = inner {
            if let Ok(mut s) = setup_err_in.lock() {
                *s = Some(e.message().to_string());
            }
        }
    })
    .map_err(|e| e.to_string())?;

    match tokio::time::timeout(PRINT_TIMEOUT, rx).await {
        Ok(Ok(None)) => Ok(()),
        Ok(Ok(Some(m))) => Err(m),
        Ok(Err(_)) => Err(setup_err
            .lock()
            .ok()
            .and_then(|mut s| s.take())
            .unwrap_or_else(|| "打印任务未能派发到 WebView2".to_string())),
        Err(_) => Err("生成 PDF 超时".to_string()),
    }
}
