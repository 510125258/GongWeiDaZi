use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// 本地数据目录配置：存于**默认** app_data_dir 根（该位置永不整体移动），
/// 启动总能读到（Windows 上 app_data_dir == app_config_dir）。
#[derive(Serialize, Deserialize, Default)]
pub struct DataPathConfig {
    /// 自定义数据根目录（绝对路径）；null/缺失 = 用默认 app_data_dir
    #[serde(default)]
    pub data_dir: Option<String>,
    /// 迁移前的数据目录：下次启动清理其中残留的旧 client.db（活动库在 data_dir）
    #[serde(default)]
    pub previous_data_dir: Option<String>,
}

pub fn config_file(default_data_dir: &Path) -> PathBuf {
    default_data_dir.join("paths.json")
}

/// 读取数据目录配置：读到非空绝对路径才 Some；缺失/损坏 → None（走默认）
pub fn read_data_config(default_data_dir: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(config_file(default_data_dir)).ok()?;
    let cfg: DataPathConfig = serde_json::from_str(&text).ok()?;
    let Some(dir) = cfg.data_dir else { return None };
    let dir = dir.trim().trim_end_matches(|c| c == '\\' || c == '/');
    if dir.is_empty() {
        return None;
    }
    let p = PathBuf::from(dir);
    if !p.is_absolute() {
        return None;
    }
    Some(p)
}

/// 原子写配置：写 .tmp 再 rename，防崩溃写坏指针文件
pub fn write_data_config(default_data_dir: &Path, data_dir: &str, previous_data_dir: &str) -> Result<(), String> {
    std::fs::create_dir_all(default_data_dir).map_err(|e| format!("创建默认目录失败: {e}"))?;
    let json = serde_json::to_string(&DataPathConfig {
        data_dir: Some(data_dir.to_string()),
        previous_data_dir: Some(previous_data_dir.to_string()),
    })
    .map_err(|e| e.to_string())?;
    std::fs::write(default_data_dir.join("paths.json.tmp"), json).map_err(|e| e.to_string())?;
    std::fs::rename(default_data_dir.join("paths.json.tmp"), config_file(default_data_dir))
        .map_err(|e| format!("写入配置失败: {e}"))?;
    Ok(())
}

/// 读取 previous_data_dir（迁移前的数据目录，供启动清理残留旧 DB）
pub fn read_previous_data_dir(default_data_dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(config_file(default_data_dir)).ok()?;
    let cfg: DataPathConfig = serde_json::from_str(&text).ok()?;
    let Some(dir) = cfg.previous_data_dir else { return None };
    let dir = dir.trim().trim_end_matches(|c| c == '\\' || c == '/');
    if dir.is_empty() {
        return None;
    }
    Some(dir.to_string())
}

/// 路径归一：`/`→`\`、去尾分隔符、ASCII 小写（Windows 大小写不敏感比较用）
pub fn norm_path(p: &Path) -> String {
    p.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches(|c| c == '\\' || c == '/')
        .to_lowercase()
}

/// 大小写不敏感路径相等（Windows）
pub fn paths_eq(a: &Path, b: &Path) -> bool {
    norm_path(a) == norm_path(b)
}

/// child 是否为 parent 的子路径（分量边界，大小写不敏感；相等不算）
pub fn is_subpath(child: &Path, parent: &Path) -> bool {
    let c = norm_path(child);
    let p = norm_path(parent);
    c.len() > p.len() && c.starts_with(&p) && c.as_bytes().get(p.len()) == Some(&b'\\')
}

