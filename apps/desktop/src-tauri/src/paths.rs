use serde::Serialize;

/// **独立 LibreOffice 运行时**的路径（`resources/office-runtime`，用
/// `resources/scripts/setup-office-runtime.mjs` 产出）。
///
/// 只服务 sidecar 的格式转换；不依赖本机 Office/WPS。
#[derive(Clone)]
pub struct OfficeRuntimePaths {
    /// 自包含 Node（打包版不依赖系统 Node）
    pub node_bin: String,
    /// `app/`：`@deepseek-ai/libreoffice-kit` 的模块解析根
    pub app_dir: String,
}

/// 暴露给 JS 的本地路径信息
#[derive(Serialize)]
pub struct Paths {
    pub data_dir: String,
    pub files_dir: String,
    pub sidecar_port: u16,
}
