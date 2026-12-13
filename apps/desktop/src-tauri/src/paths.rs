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

/// **随包 dsh 运行时**的路径（`resources/dsh`，用 `resources/scripts/setup-dsh-runtime.mjs` 产出）。
#[derive(Serialize, Clone, Default)]
pub struct DshRuntimePaths {
    pub node_bin: String,
    pub app_dir: String,
    pub cli: String,
    pub plugin: String,
    pub plugin_model_tiers: String,
}

/// 暴露给 JS 的本地路径信息
#[derive(Serialize)]
pub struct Paths {
    pub data_dir: String,
    pub files_dir: String,
    pub sidecar_port: u16,
    /// 随包 dsh 运行时（没装为 None → 前端走 dev 那套）
    pub dsh: Option<DshRuntimePaths>,
    /// 随包 Python（`resources/bin/python-win-x64/python.exe`）——dsh 会话把它放到 PATH 最前，
    /// 模型跑 `python` 时用的就是产品自带那套（不依赖用户机器装没装 Python）。
    pub python_bin: String,
    /// 宿主进程的 PATH（拼 PATH 时要保留它：pwsh 等仍要靠系统路径找到）
    pub path_env: String,
}
