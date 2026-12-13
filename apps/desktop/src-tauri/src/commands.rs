use crate::db::Db;
use crate::sidecar::Sidecar;
use std::collections::HashMap;

/// Tauri 全局状态：SQLite + sidecar（setup 时初始化）
pub struct AppState {
    pub db: Db,
    /// Arc：setup 起 supervisor（退出监听/watchdog）后仍持有一份引用
    pub sidecar: std::sync::Arc<Sidecar>,
    pub data_dir: String,
    pub files_dir: String,
    /// 默认数据目录（app_data_dir；paths.json 所在，永不移动）
    pub default_data_dir: String,
}

/// 通用 HTTP POST/GET（reqwest 直连，绕开 tauri-plugin-http 的 scope 配置）。
/// 返回 (status, headers, body_text)。供 office-client 调本地 sidecar，以及远程 AI 接口调用。
#[tauri::command]
pub async fn http_fetch(
    method: String,
    url: String,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<(u16, HashMap<String, String>, String), String> {
    let client = reqwest::Client::new();
    let mut req = client
        .request(
            reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?,
            &url,
        )
        .timeout(std::time::Duration::from_millis(timeout_ms.unwrap_or(120_000)));
    if let Some(h) = headers {
        for (k, v) in h {
            req = req.header(&k, &v);
        }
    }
    if let Some(b) = body {
        req = req.body(b);
    }
    let resp = req.send().await.map_err(|e| format!("http_fetch 失败: {e}"))?;
    let status = resp.status().as_u16();
    let headers_out: HashMap<String, String> = resp
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();
    let text = resp.text().await.map_err(|e| format!("读响应失败: {e}"))?;
    Ok((status, headers_out, text))
}

/// P0 占位：验证 WebView→Rust IPC 通路
#[tauri::command]
pub fn hello(name: &str) -> String {
    format!("你好，{}！Rust 后端在线", name)
}

/// 打开外部链接（系统默认浏览器；仅允许 http/https，防配置注入）。
/// 打开**本地**文件（系统默认程序）或在**资源管理器里定位**它。
///
/// ⚠️ `open_url` 那条只放行 http/https（防注入），本地路径必须走这一支：
/// `reveal=true` → `explorer /select,"<路径>"`（打开所在文件夹并选中它）；
/// `reveal=false` → `cmd /c start "" "<路径>"`（用默认程序打开文件）。
#[tauri::command]
pub fn open_path(path: String, reveal: bool) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("路径是空的".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // ⚠️ 两条都必须 **`raw_arg`（原样拼命令行）**，不能用 `arg`：`arg` 见到空格会自作主张
        //    再加一层引号，于是 explorer 收到的是 `"/select,\"E:\…\通知 (10).pdf\""` 这种畸形参数
        //    ——真机上表现为「没定位到那个文件，窗口落在『文档』」。cmd 那条同理。
        let spawned = if reveal {
            std::process::Command::new("explorer")
                .raw_arg(format!("/select,\"{}\"", path))
                .spawn()
        } else {
            // `start` 的第一个参数是窗口标题，空标题那对引号不能省（否则带空格的路径会被当成标题）
            std::process::Command::new("cmd")
                .raw_arg("/c")
                .raw_arg(format!("start \"\" \"{}\"", path))
                .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
                .spawn()
        };
        return spawned.map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(target_os = "macos")]
    {
        let r = if reveal {
            std::process::Command::new("open").args(["-R", &path]).spawn()
        } else {
            std::process::Command::new("open").arg(&path).spawn()
        };
        return r.map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(target_os = "linux")]
    {
        let target = if reveal {
            std::path::Path::new(&path)
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone())
        } else {
            path.clone()
        };
        let r = std::process::Command::new("xdg-open").arg(target).spawn();
        return r.map(|_| ()).map_err(|e| e.to_string());
    }
    #[allow(unreachable_code)]
    Ok(())
}

/// 用系统默认程序打开一条 http/https 链接（`openExternal` 用）。
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("仅允许 http/https 链接".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("cmd")
            .args(["/c", "start", "", &url])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW：不弹命令行窗口
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&url).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(&url).spawn();
    }
    Ok(())
}

// ---------- sidecar ----------
// 全部 async：Tauri 的 async command 在 tokio 线程池执行，不阻塞主线程/事件循环
//（同步 command 跑主线程，sidecar_wait_healthy 的 sleep 循环会卡死 WebView invoke 响应）

#[tauri::command]
pub async fn sidecar_start(state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.sidecar.start()
}

#[tauri::command]
pub async fn sidecar_healthy(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    Ok(state.sidecar.is_healthy())
}

#[tauri::command]
pub async fn sidecar_wait_healthy(state: tauri::State<'_, AppState>, timeout_ms: u64) -> Result<(), String> {
    let r = state.sidecar.wait_healthy(timeout_ms);
    eprintln!("[cmd] sidecar_wait_healthy -> {:?}", r.as_ref().err());
    r
}

// ---------- db（entity = runs/files/projects/conversations） ----------

#[tauri::command]
pub async fn db_create(state: tauri::State<'_, AppState>, entity: String, id: String, data: String) -> Result<(), String> {
    state.db.create(&entity, &id, &data)
}

#[tauri::command]
pub async fn db_get(state: tauri::State<'_, AppState>, entity: String, id: String) -> Result<Option<String>, String> {
    state.db.get(&entity, &id)
}

#[tauri::command]
pub async fn db_update(state: tauri::State<'_, AppState>, entity: String, id: String, data: String) -> Result<(), String> {
    state.db.update(&entity, &id, &data)
}

#[tauri::command]
pub async fn db_delete(state: tauri::State<'_, AppState>, entity: String, id: String) -> Result<(), String> {
    state.db.delete(&entity, &id)
}

#[tauri::command]
pub async fn db_list(state: tauri::State<'_, AppState>, entity: String) -> Result<Vec<String>, String> {
    state.db.list(&entity)
}

#[tauri::command]
pub async fn db_increment(state: tauri::State<'_, AppState>, entity: String, id: String, field: String, delta: i64) -> Result<i64, String> {
    state.db.increment_number(&entity, &id, &field, delta)
}

// ---------- fs ----------

#[tauri::command]
pub async fn fs_read_b64(path: String) -> Result<String, String> {
    crate::fs::read_file_b64(&path)
}

/// **docx 预览截取**：文档太长时切出前面一段 + 末尾一句提示，交给预览引擎。
///
/// 返回 `Ok(None)` = **不用截**（本来就在上限内，或结构认不出来）——调用方照原样预览。
/// 返回 `Ok(Some(base64))` = 截好的**新 docx 字节**（原文件一个字节都没动）。
///
/// 提示文案由前端按语言给（Rust 侧不知道用户语言），`max_paragraphs` 也由前端定，
/// 这样"截多少""提示怎么说"都留在前端一处，Rust 只负责机械的切与拼。
#[tauri::command]
pub async fn docx_preview_slice(data_b64: String, max_paragraphs: usize, notice: String) -> Result<Option<String>, String> {
    let src = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data_b64.as_bytes())
        .map_err(|e| format!("字节不是合法 base64: {e}"))?;
    let xml = crate::docx_slice::read_document_xml(&src)?;
    let Some((new_xml, _kept, _dropped)) = crate::docx_slice::slice_document_xml(&xml, max_paragraphs, &notice, true)
    else {
        return Ok(None);
    };
    let bytes = crate::docx_slice::rebuild_docx(&src, &new_xml)?;
    Ok(Some(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)))
}

/// **xlsx 预览截取**：同 `docx_preview_slice`，但按**行**截（每个 sheet 各截各的）。
///
/// 为什么 xlsx 也需要它（实测，不是照搬）：10000 行 × 12 列的 `.xlsx` 喂给同一个引擎，
/// **80 秒没有任何反应**（也没报错）——它从引擎的资源策略底下溜过去了，然后开始磨。
/// 30000 行那份反而 2.3 秒就被干净拒绝。**能卡住的就得拦**，所以给它同一套。
#[tauri::command]
pub async fn xlsx_preview_slice(data_b64: String, max_rows: usize, notice: String) -> Result<Option<String>, String> {
    let src = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data_b64.as_bytes())
        .map_err(|e| format!("字节不是合法 base64: {e}"))?;
    let Some(bytes) = crate::docx_slice::slice_xlsx(&src, max_rows, &notice)? else {
        return Ok(None);
    };
    Ok(Some(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)))
}

#[tauri::command]
pub async fn fs_write_b64(path: String, data: String) -> Result<(), String> {
    crate::fs::write_file_b64(&path, &data)
}

#[tauri::command]
pub async fn fs_write_text(path: String, content: String) -> Result<(), String> {
    crate::fs::write_text(&path, &content)
}

#[tauri::command]
pub async fn fs_read_text(path: String) -> Result<String, String> {
    crate::fs::read_text(&path)
}

#[tauri::command]
pub async fn fs_move(src: String, dst: String) -> Result<(), String> {
    crate::fs::move_file(&src, &dst)
}

#[tauri::command]
pub async fn fs_copy(src: String, dst: String) -> Result<(), String> {
    crate::fs::copy_file(&src, &dst)
}

#[tauri::command]
pub async fn fs_delete(path: String) -> Result<(), String> {
    crate::fs::delete_file(&path)
}

#[tauri::command]
pub async fn fs_mkdir(path: String) -> Result<(), String> {
    crate::fs::mkdir(&path)
}

#[tauri::command]
pub async fn fs_exists(path: String) -> bool {
    crate::fs::exists(&path)
}

#[tauri::command]
pub async fn fs_stat(path: String) -> Result<(u64, u64), String> {
    crate::fs::stat(&path)
}

#[tauri::command]
pub async fn fs_list_dir(path: String) -> Result<Vec<String>, String> {
    crate::fs::list_dir(&path)
}

/// 导出全部数据：在所选目录下生成 GongWeiDaZi-backup.zip（db 3 文件 + projects-files + file-versions）。
/// 换电脑迁移用；先 checkpoint 合并 WAL 保证 db 主文件包含最新数据。
/// 原子化：zip 先写同目录 `.tmp`，全部成功后 rename 终名（半成品 zip 永不呈现为用户可见文件）。
#[tauri::command]
pub async fn export_all_data(
    state: tauri::State<'_, AppState>,
    dest_dir: String,
) -> Result<(), String> {
    state.db.checkpoint().map_err(|e| format!("checkpoint 失败: {e}"))?;
    let data_dir = std::path::PathBuf::from(&state.data_dir);
    let dest_dir = std::path::PathBuf::from(&dest_dir);
    let dest_zip = dest_dir.join("GongWeiDaZi-backup.zip");
    let dur = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let tmp_zip = dest_dir.join(format!(
        ".GongWeiDaZi-backup.zip.{}.{}.{}.tmp",
        std::process::id(),
        dur.as_secs(),
        dur.subsec_nanos()
    ));
    let build = (|| -> Result<(), String> {
        let file = std::fs::File::create(&tmp_zip).map_err(|e| format!("创建备份文件失败: {e}"))?;
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for name in ["client.db", "client.db-wal", "client.db-shm"] {
            let src = data_dir.join(name);
            if src.exists() {
                writer
                    .start_file(name, opts.clone())
                    .map_err(|e| format!("写入 {name} 头失败: {e}"))?;
                let mut f = std::fs::File::open(&src).map_err(|e| format!("读取 {name} 失败: {e}"))?;
                std::io::copy(&mut f, &mut writer).map_err(|e| format!("打包 {name} 失败: {e}"))?;
            }
        }
        for sub in ["projects-files", "file-versions"] {
            let src = data_dir.join(sub);
            if src.exists() {
                add_dir_to_zip(&mut writer, &src, sub, &opts).map_err(|e| format!("打包 {sub} 失败: {e}"))?;
            }
        }
        writer.finish().map_err(|e| format!("写 zip 失败: {e}"))?;
        Ok(())
    })();
    build.map_err(|e| {
        let _ = std::fs::remove_file(&tmp_zip);
        e
    })?;
    crate::fs::promote_over(
        &tmp_zip.to_string_lossy(),
        &dest_zip.to_string_lossy(),
    )?;
    Ok(())
}

/// 递归把目录内容写入 zip（保留相对路径结构）
fn add_dir_to_zip(
    writer: &mut zip::ZipWriter<std::fs::File>,
    dir: &std::path::Path,
    prefix: &str,
    opts: &zip::write::SimpleFileOptions,
) -> Result<(), String> {
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let rel = format!("{}/{}", prefix, entry.file_name().to_string_lossy());
        if path.is_dir() {
            // 写目录条目（保留空目录/分组层级，导入解压时重建）
            writer
                .add_directory(format!("{rel}/"), opts.clone())
                .map_err(|e| e.to_string())?;
            add_dir_to_zip(writer, &path, &rel, opts)?;
        } else {
            writer.start_file(rel, opts.clone()).map_err(|e| e.to_string())?;
            let mut f = std::fs::File::open(&path).map_err(|e| e.to_string())?;
            std::io::copy(&mut f, writer).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// 恢复数据到暂存区（不动当前数据）：解压备份 zip 到系统临时区 → 把项目归属重写为当前登录账号 →
/// 写 restore-pending.flag。重启应用后 lib.rs setup 检测 flag 才真正应用（替换当前数据，先备份当前到 backup-before-restore-<ts>）。
/// 账号隔离下必须绑定当前账号，否则导入的数据不归属当前账号而不可见。
#[tauri::command]
pub async fn stage_restore(
    state: tauri::State<'_, AppState>,
    zip_path: String,
    target_user_id: String,
) -> Result<(), String> {
    eprintln!("[restore] stage_restore start zip={zip_path}");
    let pending_root = std::env::temp_dir().join("gongweidazi-restore");
    if pending_root.exists() {
        std::fs::remove_dir_all(&pending_root).map_err(|e| format!("清理暂存区失败: {e}"))?;
    }
    std::fs::create_dir_all(&pending_root).map_err(|e| format!("创建暂存区失败: {e}"))?;
    let file = std::fs::File::open(&zip_path).map_err(|e| format!("打开备份文件失败: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("备份文件不是有效的 zip: {e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        // 防路径穿越：只允许相对路径，拒绝 .. 与绝对路径
        let safe = name.replace('\\', "/");
        if safe.starts_with("..") || std::path::Path::new(&safe).is_absolute() {
            return Err(format!("备份包含非法路径: {name}"));
        }
        let out = pending_root.join(&safe);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut dest = std::fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut dest).map_err(|e| e.to_string())?;
        }
    }
    eprintln!("[restore] 解压完成 {} 条", archive.len());
    if !pending_root.join("client.db").exists() {
        return Err("备份中缺少 client.db，无法恢复。请选择「导出数据」生成的备份 zip 文件。".into());
    }
    // 导入重写：项目归属改为当前账号 + 把旧数据目录路径重写为新目录（换机后磁盘位置变化，否则文件打不开/结构丢失）
    rewrite_db_import(&pending_root.join("client.db"), &target_user_id, &state.data_dir)?;
    eprintln!("[restore] db 重写完成，写 flag");
    // flag 存 pending 路径；重启时 setup 据此应用
    std::fs::write(
        std::path::PathBuf::from(&state.data_dir).join("restore-pending.flag"),
        pending_root.to_str().unwrap_or(""),
    )
    .map_err(|e| format!("写入恢复标记失败: {e}"))?;
    eprintln!("[restore] stage_restore done");
    Ok(())
}

/// 导入重写：备份 db 里 projects/runs 的 userId 改为当前账号；并把所有以「旧数据目录」开头的绝对路径
/// 重写为新数据目录（换机后磁盘位置变化，file.path/run 路径必须同步，否则目录结构/文件打不开）。
fn rewrite_db_import(
    db_path: &std::path::Path,
    target_user_id: &str,
    new_data_dir: &str,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path).map_err(|e| format!("打开备份库失败: {e}"))?;
    // 推断旧数据目录前缀：第一条项目首个文件 path 在 \projects-files\ 前的部分
    let old_prefix: Option<String> = {
        let mut found = None;
        if let Ok(mut stmt) = conn.prepare("SELECT data FROM \"projects\" LIMIT 1") {
            if let Ok(mut rows) = stmt.query([]) {
                if let Ok(Some(row)) = rows.next() {
                    if let Ok(data) = row.get::<_, String>(0) {
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&data) {
                            if let Some(files) = v.get("files").and_then(|f| f.as_array()) {
                                for f in files {
                                    if let Some(p) = f.get("path").and_then(|x| x.as_str()) {
                                        let idx = p.find("\\projects-files\\").or_else(|| p.find("/projects-files/"));
                                        if let Some(i) = idx {
                                            found = Some(p[..i].to_string());
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        found
    };
    let need_path_rewrite = match &old_prefix {
        Some(p) => !p.eq_ignore_ascii_case(new_data_dir),
        None => false,
    };
    for entity in ["projects", "runs"] {
        let rows: Vec<(String, String)> = {
            let mut stmt = conn
                .prepare(&format!("SELECT id, data FROM \"{entity}\""))
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in mapped {
                out.push(r.map_err(|e| e.to_string())?);
            }
            out
        };
        for (id, data) in rows {
            if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&data) {
                let mut changed = false;
                if let Some(uid) = v.get_mut("userId") {
                    if uid.is_string() && uid.as_str() != Some(target_user_id) {
                        *uid = serde_json::Value::String(target_user_id.to_string());
                        changed = true;
                    }
                }
                if need_path_rewrite {
                    if let Some(prefix) = &old_prefix {
                        if rewrite_path_prefix_json(&mut v, prefix, new_data_dir) {
                            changed = true;
                        }
                    }
                }
                if changed {
                    conn.execute(
                        &format!("UPDATE \"{entity}\" SET data=?1 WHERE id=?2"),
                        rusqlite::params![v.to_string(), id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
    }
    Ok(())
}

/// 递归重写以旧数据目录开头的路径字符串为新数据目录（Windows 盘符大小写不敏感；只重写真正的数据目录子路径）
fn rewrite_path_prefix_json(v: &mut serde_json::Value, old_prefix: &str, new_data_dir: &str) -> bool {
    match v {
        serde_json::Value::String(s) => {
            // get 按 UTF-8 边界安全取前缀（避免切在多字节字符中间 panic）
            let matches = s
                .get(..old_prefix.len())
                .map(|p| p.eq_ignore_ascii_case(old_prefix))
                .unwrap_or(false);
            if matches
                && (s.contains("\\projects-files\\")
                    || s.contains("/projects-files/")
                    || s.contains("\\file-versions\\")
                    || s.contains("\\office-share\\")
                    || s.contains("\\sandbox\\"))
            {
                *s = format!("{}{}", new_data_dir, &s[old_prefix.len()..]);
                true
            } else {
                false
            }
        }
        serde_json::Value::Array(arr) => {
            let mut changed = false;
            for item in arr.iter_mut() {
                if rewrite_path_prefix_json(item, old_prefix, new_data_dir) {
                    changed = true;
                }
            }
            changed
        }
        serde_json::Value::Object(map) => {
            let mut changed = false;
            for val in map.values_mut() {
                if rewrite_path_prefix_json(val, old_prefix, new_data_dir) {
                    changed = true;
                }
            }
            changed
        }
        _ => false,
    }
}

/// 递归复制目录（换机导出/恢复用；跳过目标不存在冲突）
pub(crate) fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// 数据目录路径（供 JS 拼项目文件路径用）
#[tauri::command]
pub async fn paths(state: tauri::State<'_, AppState>) -> Result<crate::paths::Paths, String> {
    eprintln!("[cmd] paths data_dir={}", state.data_dir);
    Ok(crate::paths::Paths {
        data_dir: state.data_dir.clone(),
        files_dir: state.files_dir.clone(),
        sidecar_port: state.sidecar.port,
    })
}

/// 数据目录路径信息（设置弹窗展示）
#[derive(serde::Serialize)]
pub struct DataPathInfo {
    pub current: String,
    pub default: String,
}

#[tauri::command]
pub async fn get_data_path(state: tauri::State<'_, AppState>) -> Result<DataPathInfo, String> {
    Ok(DataPathInfo {
        current: state.data_dir.clone(),
        default: state.default_data_dir.clone(),
    })
}

/// 修改本地数据保存路径（**真正迁移**）：改路径或恢复默认时，把当前数据目录的文件/DB/运行记录
/// 全部搬到新路径，旧目录清空不留（仅剩被锁的旧 client.db，下次启动清理）。
/// 顺序：停 sidecar → 建新目录 → DB 备份+重写路径前缀 → 搬目录 → 写配置（提交点）→ 重启。
#[tauri::command]
pub async fn set_data_path(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    new_path: String,
) -> Result<(), String> {
    let new_dir = validate_data_path(&new_path, &state.data_dir)?;
    let old_dir = std::path::PathBuf::from(&state.data_dir);
    // 1) 停 sidecar：释放 office-share / agent-work 等文件句柄，否则跨卷搬移可能被占用
    state.sidecar.stop();
    // 2) 建新目录
    std::fs::create_dir_all(&new_dir).map_err(|e| format!("创建目录失败: {e}"))?;
    // 3) DB 迁移：备份活库到 <new>/client.db，副本上重写 old_dir→new_dir 路径前缀
    let new_db = new_dir.join("client.db");
    if let Err(e) = state.db.migrate_data_dir(new_db.to_str().unwrap(), &old_dir.to_string_lossy(), new_dir.to_str().unwrap()) {
        let _ = state.sidecar.start();
        return Err(e);
    }
    // 4) 搬目录：旧目录除 client.db*/paths.json 外全部移到新位置（同卷 rename，跨卷 copy+删）
    if let Err(e) = move_data_contents(&old_dir, &new_dir) {
        let _ = state.sidecar.start();
        return Err(e);
    }
    // 5) 写配置（提交点）→ 延迟重启
    crate::config::write_data_config(
        std::path::Path::new(&state.default_data_dir),
        new_dir.to_str().unwrap(),
        &old_dir.to_string_lossy(),
    )?;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(600));
        app.restart(); // 重启：dev 下须 vite 独立运行（不经 tauri dev），否则会话被杀
    });
    Ok(())
}

/// 把旧目录顶层条目搬到新目录（跳过 client.db*/paths.json —— DB 已备份迁移，配置留在默认位置）。
/// 同卷 rename 秒移；跨卷失败回退「递归 copy + 删原」（copy 先加后删，崩溃时源完整可重试）。
fn move_data_contents(old_dir: &std::path::Path, new_dir: &std::path::Path) -> Result<(), String> {
    const SKIP: &[&str] = &["client.db", "client.db-wal", "client.db-shm", "paths.json", "paths.json.tmp"];
    for entry in std::fs::read_dir(old_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if SKIP.iter().any(|s| s.eq_ignore_ascii_case(&name)) {
            continue;
        }
        let dst = new_dir.join(&name);
        if dst.exists() {
            return Err(format!("目标目录已存在「{name}」，请先处理"));
        }
        if std::fs::rename(entry.path(), &dst).is_err() {
            copy_dir(&entry.path(), &dst)?;
            std::fs::remove_dir_all(entry.path()).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn copy_dir(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let src_p = entry.path();
        let dst_p = dst.join(entry.file_name());
        if src_p.is_dir() {
            copy_dir(&src_p, &dst_p)?;
        } else {
            std::fs::copy(&src_p, &dst_p).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// 校验新路径：非空 → 展开 %VAR% → 绝对 → 非文件 → 拒绝与当前相同/互为子路径 → 返回 PathBuf
fn validate_data_path(new_path: &str, current_dir: &str) -> Result<std::path::PathBuf, String> {
    let trimmed = new_path.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".into());
    }
    let expanded = expand_env_vars(trimmed);
    let p = std::path::PathBuf::from(expanded);
    if !p.is_absolute() {
        return Err("请填写绝对路径（如 D:\\工位搭子Data）".into());
    }
    if p.is_file() {
        return Err("路径指向一个文件，请填写目录".into());
    }
    let cur = std::path::Path::new(current_dir);
    if crate::config::paths_eq(&p, cur) {
        return Err("新路径与当前数据目录相同".into());
    }
    if crate::config::is_subpath(&p, cur) || crate::config::is_subpath(cur, &p) {
        return Err("新路径不能是当前数据目录的子目录，也不能包含当前数据目录".into());
    }
    Ok(p)
}

/// 简单展开 Windows 环境变量 %VAR%；未定义变量保留原样
fn expand_env_vars(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        if let Some(end) = after.find('%') {
            let var = &after[..end];
            match std::env::var(var) {
                Ok(v) => out.push_str(&v),
                Err(_) => {
                    out.push('%');
                    out.push_str(var);
                    out.push('%');
                }
            }
            rest = &after[end + 1..];
        } else {
            out.push('%');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

/// 通知主窗口刷新项目文件树（伴生窗写入 VBA 生成 .xlsm 平级文件后调用）
#[tauri::command]
pub fn notify_project_files_changed(app: tauri::AppHandle, project_id: String) -> Result<(), String> {
    use tauri::Emitter;
    let _ = app.emit("project-files-changed", project_id);
    Ok(())
}
