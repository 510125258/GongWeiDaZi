//! **授权通行证的本地验签**（ES256 / ECDSA P-256）。
//!
//! ## 为什么必须本地验签、不能"拿票去问服务端"
//!
//! 最早那版是"客户端拿票去问服务端对不对"——**问的就是那个可能被代理的服务端**。
//! 本地攻击者改 hosts + 装一张受信任根证书 + 搭个假服务端，问什么它都答"对"，
//! 于是授权到期照样能用（客户端进直连模式、用自己的 Key，不付授权费）。
//!
//! 挡得住这种攻击的只有一样东西：**一个他签不出来的签名**。所以票由服务端私钥签、
//! 公钥放在下面（公开的，进仓库没问题），**本地验签、不问任何人**。
//!
//! ## 为什么在 Rust 而不是 JS（这里换过一次，记下来免得来回折腾）
//!
//! 中途一度放在 JS（WebCrypto）：那时是因为 **CNG 那条路走不通** —— `windows-rs` 的
//! `BCryptExportKey` 包装漏了 `cboutput`，阳性对照连 CNG 自己生成的密钥都导不出来，
//! 等于在调第三方包装而不是写业务。
//!
//! 后来发现根本不必碰 CNG：**`ring` 早就在依赖树里**（reqwest/rustls 拉的），
//! 而它的 `ECDSA_P256_SHA256_FIXED` 正好验的是**定长 r‖s** —— 与服务端
//! `dsaEncoding: 'ieee-p1363'` 的输出逐字节同形。于是移回 Rust：
//! **放 JS 里，纯前端改包（dev / 未打包）就能绕过；放这里，两边都得改二进制。**
//!
//! ## 如实说：它挡不住什么
//!
//! 挡不住**改二进制**的人（把 `assert_entitled` 那一调用 patch 掉即可）。
//! 它挡的是"改 hosts + 装张证书 + 搭个假服务端"那一档 —— 把门槛从"配个代理"抬到"逆向改二进制"。
//! 这是本项目所有客户端措施的共同上限。
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
use sha2::{Digest, Sha256};

/// **通行证公钥**（未压缩点 `04||X||Y`，65 字节）—— 全项目就这一对。
///
/// 与 `apps/api/ticket-key.env` 里那把私钥配对，由 `pnpm ticket:gen` **从私钥推导着写**。
/// **别手抄**：抄错一个字节的表现是"所有票都验不过"（AI 全挂），而日志里只会写"授权已到期"。
/// `pnpm ticket:check` 会当场比出来（它拿私钥推一遍，跟这里的常量逐个字节比）。
const TICKET_PUBLIC_POINT: [u8; 65] = [
    0x04, 0x57, 0xf4, 0xc2, 0xd5, 0x9d, 0x7b, 0x59, 0xa6, 0xcd, 0xfb, 0x86,
    0xf8, 0x37, 0x25, 0x86, 0x17, 0x34, 0xdc, 0xc0, 0xf3, 0x52, 0x86, 0x37,
    0xca, 0xbb, 0x83, 0x04, 0xb8, 0x07, 0xf0, 0x18, 0xc7, 0xb7, 0x60, 0xa6,
    0x77, 0xf9, 0xf2, 0x44, 0x9c, 0x97, 0x2e, 0xc1, 0x00, 0xe0, 0xdf, 0x09,
    0xd2, 0xa1, 0x05, 0x6e, 0xdc, 0xdd, 0x40, 0xed, 0x6d, 0x6b, 0x4c, 0xb9,
    0x1d, 0x46, 0xa0, 0xae, 0x37,
];

/// 票里带的声明（我们自己发的，字段固定）
#[derive(serde::Deserialize)]
struct Claims {
    /// `entitlement` —— 与访问令牌区分
    typ: Option<String>,
    sub: Option<String>,
    /// 机器绑定：`sha256(trim + 小写的原始指纹)`。
    /// ⚠️ 用它而不是服务端那把 HMAC：HMAC 的密钥只在服务端，**客户端算不出来就验不了** ——
    /// "凡是客户端要校验的，都必须是客户端算得出来的"，这是本地验签对票格式的硬要求。
    dev: Option<String>,
    exp: Option<i64>,
}

/// 所有失败都归成这一句：**不细分原因**（签名错 / 过期 / 不是这台机器），
/// 分细等于告诉改包的人卡在哪一步。上层把它映射成"授权不可用"。
fn bad() -> String {
    "LICENSE.EXPIRED".to_string()
}

/// `sha256(指纹小写去空白)`：与 `apps/api` 侧签发时同一算法（那边从 `x-device-fp` 头算）。
pub fn device_hash(raw: &str) -> String {
    let mut h = Sha256::new();
    h.update(raw.trim().to_lowercase().as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// 验一张票。通过返回 `Ok(())`；任何问题都是 `LICENSE.EXPIRED`。
///
/// `device_raw` 是本机原始指纹（与发给服务端的 `x-device-fp` 同一个串）；
/// 取不到就不校验绑定，与服务端签发时的口径一致（那边拿不到指纹时票里不绑）。
pub fn verify(ticket: &str, device_raw: &str) -> Result<(), String> {
    let parts: Vec<&str> = ticket.split('.').collect();
    if parts.len() != 3 {
        return Err(bad());
    }
    let (head, body, sig) = (parts[0], parts[1], parts[2]);
    let sig = URL_SAFE_NO_PAD.decode(sig).map_err(|_| bad())?;
    // 定长 r‖s，P-256 恒 64 字节。DER 编码会是 70+ —— 收到就说明对方不是我们的签发端。
    if sig.len() != 64 {
        return Err(bad());
    }
    let signed = format!("{head}.{body}");
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &TICKET_PUBLIC_POINT[..])
        .verify(signed.as_bytes(), &sig)
        .map_err(|_| bad())?;

    let payload = URL_SAFE_NO_PAD.decode(body).map_err(|_| bad())?;
    let c: Claims = serde_json::from_slice(&payload).map_err(|_| bad())?;
    if c.typ.as_deref() != Some("entitlement") {
        return Err(bad());
    }
    if c.sub.as_deref().unwrap_or("").is_empty() {
        return Err(bad());
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    if c.exp.unwrap_or(0) <= now {
        return Err(bad());
    }
    if let Some(want) = c.dev.as_deref().filter(|s| !s.is_empty()) {
        if device_hash(device_raw) != want {
            return Err(bad());
        }
    }
    Ok(())
}

