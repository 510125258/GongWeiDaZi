//! **产品路径的配置生成**：profile 初始化 + patch 生成 + DSH_HOME 准备。
//!
//! 第 0 期是手写 patch 在测试台上跑的；这一层把它变成"程序自己生成"——手写的 patch 迟早会和
//! 代码漂移（漏一条禁用的隐私行、权限没钉住、模型 id 对不上），而这些都是**静默失败**。
//!
//! 三条来自实测的硬要求：
//!   1. **权限必须显式钉**：base 的默认 preset 表里还挂着 `danger-full-access`，
//!      而默认 approval 是 `ask`——SDK 形态下没有回答者，`ask` 会 fail closed。
//!   2. **隐私行必须关**：`session-log-deepseek` 默认开着（一条往 DeepSeek 上报的请求路径），
//!      连同 `otel` / `session-telemetry-otel` / `deepseek-account` 一起。
//!   3. **模型 id 必须与这里声明的逐字一致**：不一致 dsh 直接拒
//!      （`pi-ai provider "sheetpilot" has no configured model "<id>"`）。
//!
//! ⚠️ 本文件生成的 patch **是派生物**：手改它会在下次启动被覆盖。要改行为改这里的模板。

use std::path::PathBuf;

/// 生成 patch 需要的全部输入。三条路由的 base 由调用方算
/// （平台里是 `<api>/api/llm/v1`、`<api>/api/llm/vision/v1` 与 `<api>/api/llm/image/v1`）。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")] // 与 DshLaunch 同理：嵌套结构体的字段名不自动转
pub struct PatchConfig {
    /// agent 那条路由的 base（OpenAI 兼容）
    pub agent_base_url: String,
    /// vision 那条路由的 base
    pub vision_base_url: String,
    /// image 那条路由的 base（图片生成档；平台里是 `<api>/api/llm/image/v1`）。
    /// 缺省 = 不声明这条路由（旧调用方发给我们的载荷里没有它，不该让整份 patch 失败）。
    #[serde(default)]
    pub image_base_url: String,
    /// 桌面 JWT 放在哪个环境变量里（dsh 的 credential seam 按引用名解析）
    pub token_env: String,
    /// 我们那三个工具所属插件的**源文件绝对路径**（dev 期直接挂源码，不需要打包）
    pub plugin_path: String,
    /// 声明给 dsh 的 agent 模型 id
    pub agent_model: String,
    /// 声明给 dsh 的 vision 模型 id
    pub vision_model: String,
    /// 声明给 dsh 的 image 模型 id
    #[serde(default)]
    pub image_model: String,
    /// **随包 Office 技能**（`@deepseek-ai/dsh-skill-office` 的入口绝对路径）与它的 Node。
    ///
    /// 这一对是 2026-10-02 补的：harness 客户端处理 Word/Excel/PPT 靠的就是这个包里的
    /// 三份技能（`office-docx`/`office-pptx`/`office-xlsx`，明写「**只用随包 LibreOffice**」），
    /// 而我们的 profile（`dsh-base` + `dsh-sdk-app`）**没挂它** —— 于是模型手上既没有那套流程，
    /// 也拿不到"转 PDF 渲出来核对"的路，只能去够 Word COM 和 OCR。
    ///
    /// 两个都给才挂（dev 走仓库时可以为空：那边是 dsh 仓库自己的组合，不需要我们插）。
    #[serde(default)]
    pub skill_office_path: Option<String>,
    #[serde(default)]
    pub node_bin: Option<String>,
    /// **档位插件**（`@sheetpilot/dsh-plugin-model-tiers`）的入口路径。
    ///
    /// 它的活是**按内容选档**：dsh 的模型是按会话选的、不按内容，而"这一步要不要看图"是内容的事
    /// ——上下文里有图且视觉识别那一档配着，它就改写路由。给了才挂。
    #[serde(default)]
    pub tiers_plugin_path: Option<String>,
    /// **平台根**（如 `http://localhost:3001`）。档位插件拿它去问 `GET /api/llm/tiers`
    /// （三档配没配——判据在服务端，与闸口同一份）。空着就不挂那个插件。
    #[serde(default)]
    pub api_root: String,
    /// **`present` 工具**（`@deepseek-ai/dsh-tool-present`）的入口路径。
    ///
    /// 它让**模型自己声明"我交付了哪几份"**（`present({files:[…]})` → 会话事件
    /// `deliverables/presented`）——harness 的"产出"就是这么来的（`packages/deliverables`）。
    /// 我们原来是**扫工作区 + 按名字猜**，于是中间物（切出来的 `tiles/`）会被当成产出落进项目树。
    #[serde(default)]
    pub present_tool_path: Option<String>,
    /// **授权模式直连**（方案 `docs/BYOK-DIRECT-LLM-PLAN.md` §3.4）：给了就把三条路由打到
    /// 用户自己的端点，不给就照旧打到平台（积分模式、以及授权模式下"配置不全"的兜底）。
    #[serde(default)]
    pub direct: Option<DirectRouting>,
}

/// 直连里**一档**：用户自己的端点 / 模型 / 密钥从哪个环境变量来。
///
/// ⚠️ **密钥只以环境变量名的形式出现**：patch 是**明文落盘**的
/// （`<数据根>/dsh-home/sheetpilot.patch.yml`），明文写进去等于把 Key 写进磁盘（方案 §1.4 地雷 1）。
/// dsh 的 credential seam 会回落进程环境——今天的 `SHEETPILOT_TOKEN` 就是这么用的。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")] // 与 PatchConfig 同理：嵌套结构体的字段名不自动转
pub struct DirectTier {
    pub base_url: String,
    pub model: String,
    /// 密钥所在的环境变量名（`needs_key == false` 时忽略）
    #[serde(default)]
    pub api_key_env: String,
    /// 这一档要不要密钥。缺省 true。与 `llm-access.service.ts` 的 `profileUsable` **同口径**——
    /// 两边不一致会出现"客户端以为能用、服务端认为没配"这种自相矛盾。
    #[serde(default = "default_true")]
    pub needs_key: bool,
}

fn default_true() -> bool {
    true
}

/// 直连的三档路由。**`agent` 必给**（它就是主路由）；vision / image 没配就不声明那条。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectRouting {
    pub agent: DirectTier,
    #[serde(default)]
    pub vision: Option<DirectTier>,
    #[serde(default)]
    pub image: Option<DirectTier>,
}

/// 校验：**静默失败是这个文件最贵的错**（见文件头）。
///
/// 只在 `direct` 那一支上校验——平台那支是既有的、已经在跑的路径，不动它。
/// 直连给了却缺项时，宁可启动就报 Err，也不要生成一份"模型一用就炸"的 patch
/// （`baseURL: ''` / 空模型 id 都不会在生成期报错，只在上游调用时报，而且报得很难懂）。
pub fn validate(cfg: &PatchConfig) -> Result<(), String> {
    let Some(d) = &cfg.direct else { return Ok(()) };
    let tiers: [(&str, Option<&DirectTier>); 3] =
        [("agent", Some(&d.agent)), ("vision", d.vision.as_ref()), ("image", d.image.as_ref())];
    for (name, t) in tiers {
        let Some(t) = t else { continue };
        if t.base_url.trim().is_empty() || t.model.trim().is_empty() {
            return Err(format!("直连的 {name} 档缺 baseUrl 或 model——不许生成空路由"));
        }
        if t.needs_key && t.api_key_env.trim().is_empty() {
            return Err(format!("直连的 {name} 档要密钥，却没给环境变量名"));
        }
    }
    Ok(())
}

/// 随包 Office 技能那一行（**两个都给才挂**）。
///
/// 挂上之后模型就有一份 `office-docx` 这类技能：它明写「只用随包 LibreOffice」，
/// 并用 `<libreoffice-kit>/lib/cli.js` 把文档转 PDF——**不碰 Word COM、不碰 OCR**。
/// `present` 工具那一行（给了路径才挂）。**模型据此声明交付物**。
fn present_row(cfg: &PatchConfig) -> String {
    match &cfg.present_tool_path {
        Some(p) => format!("    - id: tool-present
      name: '{p}'
"),
        None => String::new(),
    }
}

/// image 那条路由（**给了 base 才声明**）。
///
/// 为什么不像另两条那样无条件写死：`image_base_url` 是后加的字段，旧调用方（打包版客户端、
/// 或只是前端热重载过而 Rust 侧还是老二进制）发来的载荷里没有它——那时声明一条
/// `baseURL: ''` 的路由就是个坏 provider（模型能看见它、一用就炸）。空着不声明最干净。
fn image_provider_row(cfg: &PatchConfig) -> String {
    if cfg.image_base_url.is_empty() {
        return String::new();
    }
    format!(
        "      sheetpilot-image:
        displayName: SheetPilot Image
        api: openai-completions
        baseURL: '{}'
        apiKeyEnv: {}
        models:
          - id: {}
            name: SheetPilot Image
            contextWindow: 200000
            input: [text, image]
",
        cfg.image_base_url, cfg.token_env, cfg.image_model
    )
}

/// 档位插件那一行（**路径与平台根都给才挂**）。
///
/// `vision` 那一块的 provider 与 model 必须与上面 `llm-pi-ai` 里声明的**逐字一致**
/// （provider 是 providers 表的键 `sheetpilot-vision`，model 是它下面那个 id）——
/// 不一致 dsh 会拒（`pi-ai provider "…" has no configured model "…"`）。
fn model_tiers_row(cfg: &PatchConfig) -> String {
    let Some(p) = &cfg.tiers_plugin_path else { return String::new() };
    // **直连**：这一行**不问平台**（方案 §3.5）——事实由"声明了哪几档"直接推出，
    // 所以不需要 apiBase / tokenEnv，只要三档各自的落点。
    if let Some(d) = &cfg.direct {
        let mut y = format!("    - id: model-tiers
      name: '{p}'
      config:
");
        if let Some(v) = &d.vision {
            y.push_str(&format!(
                "        vision:
          provider: sheetpilot-vision
          model: {}
",
                v.model
            ));
        }
        y.push_str("        direct:
          agent:
");
        y.push_str(&direct_tier_lines(&d.agent));
        if let Some(i) = &d.image {
            y.push_str("          image:
");
            y.push_str(&direct_tier_lines(i));
        }
        return y;
    }
    if cfg.api_root.is_empty() {
        return String::new();
    }
    format!(
        "    - id: model-tiers
      name: '{p}'
      config:
        apiBase: '{}'
        tokenEnv: {}
        vision:
          provider: sheetpilot-vision
          model: {}
",
        cfg.api_root, cfg.token_env, cfg.vision_model
    )
}

/// 插件 `config.direct` 里**一档**的落点。`needs_key: false` 时**不写 `apiKeyEnv`**
/// （插件那边取不到环境变量就当没密钥用，与 patch 里那条规矩一致）。
fn direct_tier_lines(t: &DirectTier) -> String {
    let key = if t.needs_key && !t.api_key_env.is_empty() {
        format!("            apiKeyEnv: {}
", t.api_key_env)
    } else {
        String::new()
    };
    format!("            baseUrl: '{}'
            model: {}
{key}", t.base_url, t.model)
}

fn skill_office_row(cfg: &PatchConfig) -> String {
    match (&cfg.skill_office_path, &cfg.node_bin) {
        (Some(p), Some(n)) => format!(
            "    - id: skill-office
      name: '{p}'
      config:
        node: '{n}'
"
        ),
        _ => String::new(),
    }
}

/// profile 名（我们自己的那一份，从 `sdk` 模板派生）。
pub const PROFILE: &str = "sheetpilot";

/// patch 文件名。
pub const PATCH_FILE: &str = "sheetpilot.patch.yml";

/// 文件头（**两条路共用一行**：改这里两条路一起变）。
const PATCH_HEAD: &str = r#"# 由 SheetPilot 生成，**手改会在下次启动被覆盖**（模板见 apps/client/src-tauri/dsh-bridge/src/config.rs）
"#;

/// 生成 patch 内容。**返回字符串而不是写文件**——便于测，也便于排障时直接看。
///
/// **两条路**：
///   - `direct` 没给 → **平台**那三条路由（积分模式，以及授权模式下"配置不全"的 fail-closed 兜底）；
///   - `direct` 给了 → **直连**用户自己的端点（授权模式，见 docs/BYOK-DIRECT-LLM-PLAN.md §3.4）。
///
/// ⚠️ 除了"模型路由"那一块，两条路**逐字相同**——权限、隐私、联网、插件那几段共用同一份模板，
///    就是为了不让它们各漂一份（这个文件最贵的错是静默失败）。
pub fn render_patch(cfg: &PatchConfig) -> String {
    let routes = match &cfg.direct {
        Some(d) => direct_routes_block(d),
        None => platform_routes_block(cfg),
    };
    format!("{PATCH_HEAD}{routes}{}", routes_tail(cfg))
}

/// 三条路由打到**平台**（今天那条路）：`<api>/api/llm/{,vision/,image/}v1`。
///
/// 这一段是**原样搬过来的**（2026-10-04 拆函数时逐字节照抄）——积分模式整条链路都依赖它，
/// 一个字都不能漂。要改先跑 `cargo test -p sheetpilot-dsh-bridge`（里面那几条是阴性对照）。
fn platform_routes_block(cfg: &PatchConfig) -> String {
    format!(
        r#"
# ---- 模型路由：三条（agent / vision / image），都打到我们自己的 OpenAI 兼容端点 ----
# ⚠️ 三条**只是把路铺好**：dsh 的模型是"按会话/按 agent"选的，不按内容——
#    谁在哪一步用哪一条，得由插件在 `agent/request` 上改写 provider/model 来决定（方案第 2 期）。
# 按**路径**分 feature，不按 model id：模型 id 是服务端 resolve 出来的，客户端不该知道。
- id: llm-pi-ai
  config:
    providers:
      sheetpilot:
        displayName: SheetPilot
        api: openai-completions
        baseURL: '{agent_base}'
        apiKeyEnv: {token_env}
        # ⚠️ **不设 `maxRequestImageBytes`**（2026-10-02 收回）：加它（4MB→8MB）之后
        models:
          - id: {agent_model}
            name: SheetPilot
            contextWindow: 200000
            input: [text, image]
      sheetpilot-vision:
        displayName: SheetPilot Vision
        api: openai-completions
        baseURL: '{vision_base}'
        apiKeyEnv: {token_env}
        #    真机上**模型再也看不见图**（「本会话我的图像识别通道不可用」，连自制测试图都读不到）——
        #    比超限 500 更隐蔽。**按 dsh 默认（20 MiB）走**；真撞网关上限就抬网关（已抬到 25mb）。
        models:
          - id: {vision_model}
            name: SheetPilot Vision
            contextWindow: 200000
            input: [text, image]
{image_provider_row}
"#,
        agent_base = cfg.agent_base_url,
        vision_base = cfg.vision_base_url,
        token_env = cfg.token_env,
        agent_model = cfg.agent_model,
        vision_model = cfg.vision_model,
        image_provider_row = image_provider_row(cfg),
    )
}

/// 一档 provider 的 YAML（直连用）。
///
/// ⚠️ **不要密钥就不要那一行**：`needs_key == false`（本地 / 自建网关）时写 `apiKeyEnv`、
///    而环境变量是空的，`dsh-llm-pi-ai` 的 profile schema 会抛 `MISSING_CREDENTIAL`——
///    比不写难查得多（它长得像"用户没配 Key"，其实是"我们多写了一行"）。
fn direct_provider(key: &str, display: &str, t: &DirectTier) -> String {
    let key_line = if t.needs_key && !t.api_key_env.is_empty() {
        format!("        apiKeyEnv: {}
", t.api_key_env)
    } else {
        String::new()
    };
    format!(
        "      {key}:
        displayName: {display}
        api: openai-completions
        baseURL: '{}'
{key_line}        models:
          - id: {}
            name: {display}
            contextWindow: 200000
            input: [text, image]
",
        t.base_url, t.model
    )
}

/// 三条路由打到**用户自己的** OpenAI 兼容端点（授权模式直连，方案 §3.4）。
///
/// 与平台那一份的差别**只有三处**：baseURL、模型 id、密钥从哪来。
///   - **provider 键仍是 `sheetpilot` / `sheetpilot-vision` / `sheetpilot-image`**：
///     档位插件是按这两个键改写路由的（方案 §3.5），键名一改插件就找不到了；
///   - **模型 id 是用户配的那个**，且必须与 `models[].id` 逐字一致（不一致 dsh 直接拒）；
///   - **密钥只出现环境变量名**：patch 是明文落盘的（方案 §1.4 地雷 1），明文由启动方放进子进程环境。
///   - 没配的档**不声明**：`baseURL: ''` 的路由是个坏 provider（模型看得见它、一用就炸）。
fn direct_routes_block(d: &DirectRouting) -> String {
    let mut s = String::from(
        r#"
# ---- 模型路由：三条（agent / vision / image），都打到**用户自己的** OpenAI 兼容端点 ----
# ⚠️ **授权模式直连**（方案 docs/BYOK-DIRECT-LLM-PLAN.md §3.4）：平台不再中转，
#    所以 baseURL / 模型 id 都是用户在「模型」页配的那一份。
# ⚠️ 三条**只是把路铺好**：谁在哪一步用哪一条，由档位插件在 `agent/request` 上改写（§3.5）。
# ⚠️ 密钥**只写环境变量名**：本文件是明文落盘的，明文本身由启动方放进子进程环境。
- id: llm-pi-ai
  config:
    providers:
"#,
    );
    s.push_str(&direct_provider("sheetpilot", "SheetPilot", &d.agent));
    if let Some(v) = &d.vision {
        s.push_str(&direct_provider("sheetpilot-vision", "SheetPilot Vision", v));
    }
    if let Some(i) = &d.image {
        s.push_str(&direct_provider("sheetpilot-image", "SheetPilot Image", i));
    }
    if d.vision.is_none() || d.image.is_none() {
        s.push_str("# （没配的档**不声明**——`baseURL: ''` 的路由是个坏 provider）
");
    }
    s
}

/// 路由之后的那几段（权限 / 隐私 / 联网 / 插件）——**两条路共用同一份**。
fn routes_tail(cfg: &PatchConfig) -> String {
    format!(
        r#"# ---- 权限：显式钉死 ----
# base 默认表里有 danger-full-access，这里只留 workspace-write 一档。
#
# ⚠️ **2026-10-02：approval 从 never 改成 ask**（用户口径：「需要权限时弹出确认授权」）。
#    `never` 的语义是"每一次 ask 直接判 rejected"，而且会给模型灌一句
#    "Approval prompts are disabled… do not request sandbox escalation"——
#    **模型连问都问不了**，撞墙就只剩失败（真机：Word COM 被沙箱拒，AI 只能如实说"我做不到"）。
#    `ask` 之后审批走 `approval/request` 那棵 waterfall，由**我们自己那个插件**接住、
#    甩到客户端弹窗；用户点「允许一次」→ 这一次调用以更宽的档跑（只这一次，不落持久授权）。
#    没有应答者时仍然 fail closed（'unavailable'），不会静默放行。
- id: permission
  config:
    presets:
      workspace-write:
        sandbox: workspace-write
        approval: ask
    defaultPreset: workspace-write
- id: approval
  config:
    policy: ask

# ---- 隐私：关掉所有往 DeepSeek 去的路径 ----
- id: session-log-deepseek
  disabled: true
- id: otel
  disabled: true
- id: session-telemetry-otel
  disabled: true
- id: llm-deepseek
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: deepseek-account
  disabled: true
# ⚠️ `web-search-deepseek` **也在这张单子上**（2026-10-02 补上）：它要一个 `DEEPSEEK_API_KEY`，
#    我们既没有、也不该有（本产品一律走自己的代理，不往 DeepSeek 送东西）。
#    它没被关掉时的真实症状：模型一搜索就撞
#    `DeepSeek search has no API key for "DEEPSEEK_API_KEY"`，那条报错被当成工具结果收下，
#    用户看到的是"AI 说搜索坏了"。
- id: web-search-deepseek
  disabled: true

# ---- 联网：只留"取网页"，关掉"搜索" ----
# 搜索那一半依赖上面那个被关掉的 provider，留着只会给模型一个**坏工具**；
# **取网页那一半是 http，不要 key，照常可用**（用户给了链接时仍然能读）。
- id: tool-web
  config:
    search: false
    fetch: true

# ---- 我们自己的插件：注册工具 / 转发 token 流 / 暴露取消 ----
- insert:
    - id: host-bridge
      name: '{plugin_path}'
{skill_office_row}{present_row}{model_tiers_row}"#,
        plugin_path = cfg.plugin_path,
        skill_office_row = skill_office_row(cfg),
        present_row = present_row(cfg),
        model_tiers_row = model_tiers_row(cfg),
    )
}

/// 把 patch 写到 `<dsh_home>/<PATCH_FILE>`，返回绝对路径。
pub fn write_patch(dsh_home: &str, cfg: &PatchConfig) -> Result<String, String> {
    std::fs::create_dir_all(dsh_home).map_err(|e| format!("建 DSH_HOME 失败: {e}"))?;
    let path = PathBuf::from(dsh_home).join(PATCH_FILE);
    std::fs::write(&path, render_patch(cfg)).map_err(|e| format!("写 patch 失败: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// profile 是否已初始化（判据是 `cordis.yml`——`--from-default-profile` 会写它）。
pub fn profile_ready(dsh_home: &str) -> bool {
    PathBuf::from(dsh_home)
        .join("profiles")
        .join(PROFILE)
        .join("cordis.yml")
        .is_file()
}

/// 首次使用时初始化 profile（从 `sdk` 模板派生）。
///
/// 用 CLI 自己做（`--from-default-profile`）而不是我们手写那几个文件：模板的内容会随 dsh 版本变，
/// 手写等于把它的内部结构抄一遍——那次抄写迟早会过期。这一步只在**首次**跑，约十几秒。
pub fn ensure_profile(
    program: &str,
    base_args: &[String],
    process_cwd: &str,
    dsh_home: &str,
) -> Result<bool, String> {
    if profile_ready(dsh_home) {
        return Ok(false);
    }
    std::fs::create_dir_all(dsh_home).map_err(|e| format!("建 DSH_HOME 失败: {e}"))?;

    let mut cmd = std::process::Command::new(program);
    cmd.args(base_args)
        .args(["--profile", PROFILE, "--from-default-profile", "sdk"])
        .current_dir(process_cwd)
        .env("DSH_HOME", dsh_home)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = cmd.output().map_err(|e| format!("初始化 profile 失败（spawn）: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "初始化 profile 失败（exit={:?}）:\n{}",
            out.status.code(),
            err.chars().take(2000).collect::<String>()
        ));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> PatchConfig {
        PatchConfig {
            agent_base_url: "https://api.example.com/api/llm/v1".into(),
            vision_base_url: "https://api.example.com/api/llm/vision/v1".into(),
            image_base_url: "https://api.example.com/api/llm/image/v1".into(),
            token_env: "SHEETPILOT_TOKEN".into(),
            plugin_path: "F:\\SheetPilot\\packages\\dsh-plugin-host-bridge\\src\\index.ts".into(),
            agent_model: "sheetpilot-agent".into(),
            vision_model: "sheetpilot-vision".into(),
            image_model: "sheetpilot-image".into(),
            // 三个可选项：测试只关心"不挂"的那条路（挂上与否另有开关，见各自的 row 函数）
            skill_office_path: None,
            node_bin: None,
            present_tool_path: None,
            tiers_plugin_path: None,
            api_root: String::new(),
            direct: None,
        }
    }

    /// 权限两行**必须在**：默认表里有 danger-full-access、默认 approval 是 ask（fail closed）。
    #[test]
    fn 权限必须显式钉死() {
        let y = render_patch(&cfg());
        assert!(y.contains("defaultPreset: workspace-write"));
        // ⚠️ 2026-10-02 起是 `ask`（用户口径：「需要权限时弹出确认授权」）——`never` 会让模型
        //    连问都问不了，撞墙只剩失败。这条断言跟着改了，别照着"never"的老账改回去。
        assert!(y.contains("approval: ask"));
        // 只查**预设键**（注释里为了讲清缘由会提到 danger-full-access，那是应该的）
        assert!(!y.contains("danger-full-access:"), "不许把全权预设定义进生成结果");
    }

    /// 隐私行一条都不能少——漏一条就是一条静默的上报路径。
    #[test]
    fn 隐私行一条不少() {
        let y = render_patch(&cfg());
        for id in ["session-log-deepseek", "otel", "session-telemetry-otel", "llm-deepseek", "llm-deepseek-account", "deepseek-account"] {
            assert!(y.contains(&format!("- id: {id}\n  disabled: true")), "缺 {id}");
        }
    }

    /// **三条**路由的 base 与模型 id 都要落到文里，且**逐字**（不一致 dsh 直接拒）。
    #[test]
    fn 路由与模型逐字落位() {
        let y = render_patch(&cfg());
        assert!(y.contains("baseURL: 'https://api.example.com/api/llm/v1'"));
        assert!(y.contains("baseURL: 'https://api.example.com/api/llm/vision/v1'"));
        assert!(y.contains("baseURL: 'https://api.example.com/api/llm/image/v1'"));
        assert!(y.contains("- id: sheetpilot-agent"));
        assert!(y.contains("- id: sheetpilot-vision"));
        assert!(y.contains("- id: sheetpilot-image"));
        assert!(y.contains("input: [text, image]"), "read_image 的闸门要求声明图像输入");
    }

    /// 档位插件那一行：路径与平台根都给才挂，`vision` 的落点必须与 llm-pi-ai 声明的一致。
    #[test]
    fn 档位插件给齐才挂() {
        let mut c = cfg();
        assert!(!render_patch(&c).contains("model-tiers"), "没给路径就不该挂");
        c.tiers_plugin_path = Some(r"F:\p\index.js".into());
        assert!(!render_patch(&c).contains("model-tiers"), "只有路径、没有平台根也不挂");
        c.api_root = "http://localhost:3001".into();
        let y = render_patch(&c);
        assert!(y.contains("- id: model-tiers"));
        assert!(y.contains(r"name: 'F:\p\index.js'"));
        assert!(y.contains("apiBase: 'http://localhost:3001'"));
        assert!(y.contains("provider: sheetpilot-vision"), "落点必须与 llm-pi-ai 里那个 provider 键一致");
        assert!(y.contains("model: sheetpilot-vision"));
    }

    /// image 路由**给了才声明**：旧调用方（载荷里没有这个字段）不该得到一条 `baseURL: ''`
    /// 的坏 provider——模型看得见它、一用就炸，而另两条路由必须照旧。
    #[test]
    fn image_路由缺省就不声明() {
        let mut c = cfg();
        c.image_base_url = String::new();
        let y = render_patch(&c);
        assert!(!y.contains("sheetpilot-image"), "空 base 不该声明这条路由");
        assert!(y.contains("baseURL: 'https://api.example.com/api/llm/vision/v1'"), "另两条不受影响");
    }

    /// 直连时那条插件 config：**不问平台**（无 apiBase/tokenEnv），三档落点齐给，
    /// 没配的档不给（插件那边就当作"这一档不可用"）。
    #[test]
    fn 直连时档位插件配置换形状() {
        let mut c = cfg();
        c.tiers_plugin_path = Some(r"F:\p\index.js".into());
        c.api_root = "http://localhost:3001".into();
        c.direct = Some(DirectRouting {
            agent: tier("https://api.mine.com/v1", "my-agent", "SHEETPILOT_KEY_AGENT"),
            vision: Some(tier("https://api.mine.com/v1", "my-vision", "SHEETPILOT_KEY_VISION")),
            image: Some(tier("https://img.mine.com/v1", "my-image", "SHEETPILOT_KEY_IMAGE")),
        });
        let y = render_patch(&c);
        assert!(y.contains("- id: model-tiers"));
        assert!(!y.contains("apiBase:"), "直连不该再问平台");
        assert!(!y.contains("tokenEnv:"), "直连不需要桌面令牌");
        assert!(y.contains("provider: sheetpilot-vision"));
        assert!(y.contains("model: my-vision"));
        assert!(y.contains("            baseUrl: 'https://img.mine.com/v1'"));
        assert!(y.contains("            apiKeyEnv: SHEETPILOT_KEY_IMAGE"));

        // 没配视觉/出图档：那两块**不出现**（插件据此判"这一档不可用"）
        c.direct = Some(DirectRouting { agent: tier("https://api.mine.com/v1", "my-agent", "K"), vision: None, image: None });
        let y2 = render_patch(&c);
        assert!(!y2.contains("        vision:"), "没配视觉档就不该给那一段");
        assert!(!y2.contains("          image:"), "没配出图档就不该给那一段");

        // 阴性对照：平台那支照旧有 apiBase/tokenEnv
        let y3 = render_patch(&cfg_with_tiers());
        assert!(y3.contains("apiBase: 'http://localhost:3001'"));
        assert!(y3.contains("tokenEnv: SHEETPILOT_TOKEN"));
    }

    fn cfg_with_tiers() -> PatchConfig {
        let mut c = cfg();
        c.tiers_plugin_path = Some(r"F:\p\index.js".into());
        c.api_root = "http://localhost:3001".into();
        c
    }

    /// 插件的绝对路径要原样进 insert 行（Windows 反斜杠放在单引号里是字面量，安全）。
    #[test]
    fn 插件按绝对路径挂上() {
        let y = render_patch(&cfg());
        // 行 id 与插件自己 `export const name` **必须一致**（`host-bridge`）：
        // 不一致时 dsh 的加载诊断会对不上号，而"哪个插件出的事"正是排障的第一句话
        assert!(y.contains("- id: host-bridge"));
        assert!(y.contains("name: 'F:\\SheetPilot\\packages\\dsh-plugin-host-bridge\\src\\index.ts'"));
    }

    fn tier(base: &str, model: &str, env: &str) -> DirectTier {
        DirectTier { base_url: base.into(), model: model.into(), api_key_env: env.into(), needs_key: true }
    }

    /// 直连：三条路由打到**用户端点**，模型 id 逐字，密钥只出现环境变量名。
    #[test]
    fn 直连三条路由逐字落位() {
        let mut c = cfg();
        c.direct = Some(DirectRouting {
            agent: tier("https://api.mine.com/v1", "my-agent", "SHEETPILOT_KEY_AGENT"),
            vision: Some(tier("https://api.mine.com/v1", "my-vision", "SHEETPILOT_KEY_VISION")),
            image: Some(tier("https://img.mine.com/v1", "my-image", "SHEETPILOT_KEY_IMAGE")),
        });
        let y = render_patch(&c);
        assert!(y.contains("baseURL: 'https://api.mine.com/v1'"));
        assert!(y.contains("baseURL: 'https://img.mine.com/v1'"));
        assert!(y.contains("- id: my-agent"));
        assert!(y.contains("- id: my-vision"));
        assert!(y.contains("- id: my-image"));
        // provider 键**不变**：档位插件按这两个键改写路由（方案 §3.5），键名一改插件就找不到
        assert!(y.contains("      sheetpilot-vision:
"));
        assert!(y.contains("      sheetpilot-image:
"));
        // 密钥只出现**环境变量名**
        assert!(y.contains("apiKeyEnv: SHEETPILOT_KEY_AGENT"));
        assert!(y.contains("apiKeyEnv: SHEETPILOT_KEY_IMAGE"));
        // 直连时平台端点一个都不该留（fixture 那三个是 api.example.com）
        assert!(!y.contains("api.example.com"), "直连时不许再出现平台端点");
        // 权限 / 隐私那几段照旧（两条路共用一份模板）
        assert!(y.contains("defaultPreset: workspace-write"));
        assert!(y.contains("- id: web-search-deepseek
  disabled: true"));
    }

    /// 直连：**没配的档不声明**（`baseURL: ''` 的路由是个坏 provider）。
    #[test]
    fn 直连缺档就不声明() {
        let mut c = cfg();
        c.direct = Some(DirectRouting {
            agent: tier("https://api.mine.com/v1", "my-agent", "SHEETPILOT_KEY_AGENT"),
            vision: None,
            image: None,
        });
        let y = render_patch(&c);
        assert!(y.contains("- id: my-agent"));
        assert!(!y.contains("sheetpilot-vision:"), "没给视觉档就不该声明那条");
        assert!(!y.contains("sheetpilot-image:"), "没给出图档就不该声明那条");
    }

    /// `needs_key: false`（本地 / 自建网关）**不写 `apiKeyEnv`**：写了而环境变量为空会抛
    /// `MISSING_CREDENTIAL`——那错长得像"用户没配 Key"，其实是"我们多写了一行"。
    #[test]
    fn 直连不要密钥的档不写_apiKeyEnv() {
        let mut c = cfg();
        c.direct = Some(DirectRouting {
            agent: DirectTier {
                base_url: "http://localhost:11434/v1".into(),
                model: "qwen".into(),
                api_key_env: "SHEETPILOT_KEY_AGENT".into(),
                needs_key: false,
            },
            vision: None,
            image: None,
        });
        let y = render_patch(&c);
        assert!(!y.contains("apiKeyEnv: SHEETPILOT_KEY_AGENT"), "不要密钥就不许写那一行");
        assert!(y.contains("baseURL: 'http://localhost:11434/v1'"), "端点照旧要落位");
        // 阴性对照：平台那支（另一支）照旧有 apiKeyEnv，不该被牵连
        assert!(render_patch(&cfg()).contains("apiKeyEnv: SHEETPILOT_TOKEN"));
    }

    /// `validate`：直连缺项**生成期就报**，别等上游调用时才炸（那种错报得很难懂）。
    #[test]
    fn 直连缺项校验报错() {
        let mut c = cfg();
        c.direct = Some(DirectRouting { agent: tier("  ", "m", "K"), vision: None, image: None });
        assert!(validate(&c).is_err(), "空 baseUrl 必须报");
        c.direct = Some(DirectRouting { agent: tier("http://x/v1", "", "K"), vision: None, image: None });
        assert!(validate(&c).is_err(), "空 model 必须报");
        c.direct = Some(DirectRouting { agent: tier("http://x/v1", "m", ""), vision: None, image: None });
        assert!(validate(&c).is_err(), "要密钥却没给环境变量名必须报");
        c.direct = Some(DirectRouting {
            agent: DirectTier { base_url: "http://x/v1".into(), model: "m".into(), api_key_env: String::new(), needs_key: false },
            vision: None,
            image: None,
        });
        assert!(validate(&c).is_ok(), "不要密钥的档缺 key_env 是合法的");
        assert!(validate(&cfg()).is_ok(), "平台那支不校验（既有的、在跑的路径）");
    }

    /// 首次用要初始化、装好之后不重复动它（那一步十几秒，不能每次启动都跑）。
    #[test]
    fn profile_就绪判据看_cordis_yml() {
        let tmp = std::env::temp_dir().join(format!("dsh-profile-test-{}", std::process::id()));
        let home = tmp.to_string_lossy().to_string();
        let _ = std::fs::remove_dir_all(&tmp);
        assert!(!profile_ready(&home), "空目录应判未就绪");
        let p = tmp.join("profiles").join(PROFILE);
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("cordis.yml"), "[]").unwrap();
        assert!(profile_ready(&home), "有 cordis.yml 应判已就绪");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// 随包技能**得真的落到 `DSH_HOME/skills/`**：`BUNDLED_SKILLS` 少一行，模型那边就少一份
    /// 说明书，而屏幕上一句错都不会报（它会自己瞎猜格式）。
    /// i 族画布那一份（`sheetpilot-ick`，2026-10-09 由 `sheetpilot-idoc` 改名而来）就在这份表里 ——
    /// 这一格顺带把它钉住：**名字与目录名必须逐字一致**，dsh 按它索引。
    #[test]
    fn 随包技能落盘且i族画布那份在册() {
        let tmp = std::env::temp_dir().join(format!("dsh-skills-test-{}", std::process::id()));
        let home = tmp.to_string_lossy().to_string();
        let _ = std::fs::remove_dir_all(&tmp);
        ensure_skills(&home).unwrap();
        for name in ["sheetpilot-collab", "sheetpilot-report", "sheetpilot-ick", "sheetpilot-irt"] {
            let f = tmp.join("skills").join(name).join("SKILL.md");
            let body = std::fs::read_to_string(&f).unwrap_or_else(|e| panic!("{name}/SKILL.md 没落盘: {e}"));
            assert!(body.len() > 500, "{name} 的内容短得不像话（{} 字节）", body.len());
            // frontmatter 的 `name:` 得与目录同名 —— dsh 按它索引，写错了技能就找不到
            assert!(body.contains(&format!("name: {name}")), "{name} 的 frontmatter name 对不上");
        }
        // 幂等：再跑一次不报错、内容不动（1 MB 的 echarts 尤其不该每次启动都重写）
        let before = std::fs::metadata(tmp.join("skills").join("sheetpilot-report").join("assets").join("echarts.min.js")).unwrap().len();
        ensure_skills(&home).unwrap();
        let after = std::fs::metadata(tmp.join("skills").join("sheetpilot-report").join("assets").join("echarts.min.js")).unwrap().len();
        assert_eq!(before, after);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

/// 我们那份**文件系统 skill** 的内容（随二进制走，不散落在磁盘上）。
///
/// 为什么要有它：换源之后**我们那份 38KB 提示词没了**，dsh 自带的提示词又不知道本产品的约定——
/// 实测就是"让模型给几个选项让用户挑"，它**用文字列了四个问题**、根本没碰 `confirm` 工具，
/// 于是关键节点弹窗永远不出现（半悬空）。约定得有人告诉它，这就是那一处。
///
/// ⚠️ 内容里**只放跨引擎的通用事实与本产品的协作约定**，不放"我们的引擎怎么用"——
/// 引擎已经没了（方案 §2.11：这是通用知识，不是护城河）。
const SKILL_COLLAB: &str = include_str!("../skills/sheetpilot-collab/SKILL.md");
const SKILL_REPORT: &str = include_str!("../skills/sheetpilot-report/SKILL.md");

/// **报表产物快照一份**（2026-10-09 用户口径：「把 irt 这类修改和处理创建一个对应的 skill，
/// 和 ick 类似」）。
///
/// 它说的是报表那一族的三件套：`.json` 定义 / `.irt` 快照 / `.dataset` 物化数据，
/// **前一件是唯一真相、后两件是生成物**。最要紧的一条是**别手写 `.irt`**——
/// 编辑器读定义、预览分享读快照，手改快照就等于把这两处永久拆开（而且用户一保存就被重画掉）。
///
/// ⚠️ 这一份同时**如实写明今天没有「让 AI 改报表」那条路**（旧底座的 `update_report` /
/// `finishReport` 没跟着这一版恢复，见 `docs/REPORT-EDITOR-RESTORE-PLAN.md`）：
/// 与其让模型自己发明一条（写回一份 `.irt` 覆盖掉用户的快照），不如让它把话讲清楚、
/// 指回右栏那个编辑器。哪天那条路接上了（计划的第 7 期），这一节要**跟着改**。
const SKILL_IRT: &str = include_str!("../skills/sheetpilot-irt/SKILL.md");

/// **i 族画布一份**（2026-10-09 用户口径：「把 iWord 改成 iCook，后缀名称改成 ick，skill 名称也要更新；
/// 删除 ippt/ixls 以及对应的 skill」—— 原来三份，现在只剩 `sheetpilot-ick` 一份）。
///
/// 它说的是这一族唯一的格式：`.ick` 是「自包含 HTML + 一段 JSON 岛」——
/// **岛是编辑器读的唯一真相**（`i-canvas-html.ts` 的 `isModel` 就是那道硬门槛）、
/// 正文那段 HTML 是预览/分享/导出读的那一份，**两边必须一起改**。
///
/// ⚠️ 在这之前这一族**一个字都没写过**：模型全靠读手上的文件猜格式（真机里它自己起了
/// headless Chrome 去量版面，还把页几何猜成 780×1103 —— 实际是 794×1123）。
const SKILL_ICK: &str = include_str!("../skills/sheetpilot-ick/SKILL.md");

/// **HTML 报表要把图表内联进单文件产物**，用这一份。
///
/// 为什么必须随包：不随包的话模型只能联网去 CDN 拉（真机上就是这么干的：`npm pack echarts`
/// 再内联），而"产物单文件、断网机器上双击就能开"恰恰是那份技能要保证的事——**源头就不该依赖网络**。
/// 顺带把版本钉死：产物里的图表引擎不会跟着客户端的依赖漂移。
const ECHARTS_MIN_JS: &[u8] = include_bytes!("../skills/sheetpilot-report/assets/echarts.min.js");

/// 随二进制走的一个技能：目录名（同时是 frontmatter 里的 `name`）+ 它要落盘的文件。
/// 内容随二进制、不散在磁盘上——装好的客户端不该"少发一个文件就少一个技能"。
struct BundledSkill {
    name: &'static str,
    /// (相对技能目录的路径, 内容)；路径可带子目录（如 `assets/echarts.min.js`）
    files: &'static [(&'static str, &'static [u8])],
}

/// 随包技能表。**加技能就往这里加一行**，内容放进 `dsh-bridge/skills/<name>/`。
const BUNDLED_SKILLS: &[BundledSkill] = &[
    BundledSkill { name: "sheetpilot-collab", files: &[("SKILL.md", SKILL_COLLAB.as_bytes())] },
    BundledSkill {
        name: "sheetpilot-report",
        files: &[
            ("SKILL.md", SKILL_REPORT.as_bytes()),
            ("assets/echarts.min.js", ECHARTS_MIN_JS),
        ],
    },
    // i 族画布：`.ick`（iCook）那一份 —— 改画布就读它
    BundledSkill { name: "sheetpilot-ick", files: &[("SKILL.md", SKILL_ICK.as_bytes())] },
    // 报表那一族：`.irt` 快照 / `.json` 定义 / `.dataset` 三件套 —— 碰报表产物就读它
    BundledSkill { name: "sheetpilot-irt", files: &[("SKILL.md", SKILL_IRT.as_bytes())] },
];

/// 把随包技能写到 `<dsh_home>/skills/<name>/...`（**用户级根**：跨会话共用，不用每个工作区拷一份）。
///
/// 为什么选这个根而不是项目根：dsh 的 project 根是 `<工作区>/.dsh/skills`，而我们的工作区是
/// **按会话**分的目录（`agent-work/sheetpilot-agent/<会话>`）——放那儿就得每次备料都拷一遍。
/// 幂等：**逐文件按内容比**，一样就不重写（免得每次启动都动磁盘；1 MB 的 echarts 尤其）。
pub fn ensure_skills(dsh_home: &str) -> Result<(), String> {
    let root = std::path::Path::new(dsh_home).join("skills");
    for skill in BUNDLED_SKILLS {
        let dir = root.join(skill.name);
        std::fs::create_dir_all(&dir).map_err(|e| format!("建 skill 目录失败: {e}"))?;
        for (rel, content) in skill.files {
            let file = dir.join(rel);
            if let Some(parent) = file.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("建 skill 子目录失败: {e}"))?;
            }
            let same = std::fs::read(&file).map(|cur| cur.as_slice() == *content).unwrap_or(false);
            if !same {
                std::fs::write(&file, content).map_err(|e| format!("写 skill 失败: {e}"))?;
            }
        }
    }
    Ok(())
}
