use base64::Engine;
use std::io::Write;
use std::path::{Path, PathBuf};

/// 文件系统命令（WebView 经 Tauri IPC 调用；字节一律 base64 传输）。
pub fn read_file_b64(path: &str) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

pub fn write_file_b64(path: &str, b64: &str) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| e.to_string())?;
    atomic_write_bytes(Path::new(path), &bytes)
}

pub fn write_text(path: &str, content: &str) -> Result<(), String> {
    atomic_write_bytes(Path::new(path), content.as_bytes())
}

/// 同目录临时名（pid+时钟节拍保证多进程/连续写不撞名）
fn sibling_tmp(path: &Path) -> PathBuf {
    let dur = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let mut name = path.file_name().map(|s| s.to_os_string()).unwrap_or_default();
    name.push(format!(".{}.{}.{}.tmp", std::process::id(), dur.as_secs(), dur.subsec_nanos()));
    path.with_file_name(name)
}

/// 原子写盘：先写同目录 `<name>.<pid>.<t>.tmp` → fsync → rename 覆盖终名。
/// 半写/中断永不暴露为终名；Windows rename=MoveFileEx(REPLACE_EXISTING) 原子替换已存在目标。
fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = sibling_tmp(path);
    let res = (|| -> std::io::Result<()> {
        {
            let mut f = std::fs::File::create(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
        }
        std::fs::rename(&tmp, path)
    })();
    if let Err(e) = res {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(())
}

/// 供字节流类调用方（http_download_file / export_all_data）收尾：流式内容已落 `<part>`，
/// 校验/写完通过后调此把 part 原子提升为终名（同目录同卷 rename）；失败清 part。
pub fn promote_over(part: &str, dest: &str) -> Result<(), String> {
    let dest = Path::new(dest);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(part, dest).map_err(|e| {
        let _ = std::fs::remove_file(part);
        format!("写盘失败: {e}")
    })
}

pub fn read_text(path: &str) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

pub fn move_file(src: &str, dst: &str) -> Result<(), String> {
    if let Some(parent) = std::path::Path::new(dst).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(src, dst).map_err(|e| e.to_string())
}

pub fn copy_file(src: &str, dst: &str) -> Result<(), String> {
    if let Some(parent) = std::path::Path::new(dst).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::copy(src, dst).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn delete_file(path: &str) -> Result<(), String> {
    let p = std::path::Path::new(path);
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| e.to_string())
    } else if p.exists() {
        std::fs::remove_file(p).map_err(|e| e.to_string())
    } else {
        Ok(())
    }
}

pub fn mkdir(path: &str) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| e.to_string())
}

pub fn exists(path: &str) -> bool {
    std::path::Path::new(path).exists()
}

/// 返回 (size, mtime_ms)
pub fn stat(path: &str) -> Result<(u64, u64), String> {
    let m = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let modified = m
        .modified()
        .map(|t| t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0))
        .unwrap_or(0);
    Ok((m.len(), modified))
}

/// 目录下全部文件路径（递归）
pub fn list_dir(path: &str) -> Result<Vec<String>, String> {
    fn walk(dir: &std::path::Path, out: &mut Vec<String>) -> Result<(), String> {
        for e in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
            let e = e.map_err(|e| e.to_string())?;
            let p = e.path();
            if p.is_dir() {
                walk(&p, out)?;
            } else {
                out.push(p.to_string_lossy().into_owned());
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(std::path::Path::new(path), &mut out)?;
    Ok(out)
}
