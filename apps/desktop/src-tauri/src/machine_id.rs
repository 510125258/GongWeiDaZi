//! 机器指纹采集（Windows）：SMBIOS System UUID + 系统盘序列号 → `v1|<uuid>|<serial>`。
//! 只取硬件锚点：重装系统指纹不变。**不用**网卡 MAC / TPM——按产品决策排除。
//! 原始串仅 HTTPS 上送，服务端 HMAC 单向哈希落库，本进程不落盘。
//! 失败策略：uuid 缺失（定制板/极旧机）→ Err（指纹缺主锚，不伪造）；serial 缺失 → 降级 uuid-only 仍返回。

/// 采集指纹原始串。uuid 缺失才 Err；serial 拿不到填空（服务端按 UUID-only 绑定）。
pub fn collect_raw() -> Result<String, String> {
    let uuid = match smbios_system_uuid() {
        Ok(Some(u)) => u,
        Ok(None) => return Err("主板无 System UUID（SMBIOS Type1 缺失或全 FF）".into()),
        Err(e) => return Err(format!("读 SMBIOS UUID 失败: {e}")),
    };
    let serial = boot_disk_serial().unwrap_or_default();
    Ok(format!("v1|{uuid}|{serial}"))
}

/// 读 SMBIOS Type1（System Information）的 UUID，规范化成 `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`（小写，
/// 字节序按 SMBIOS 规范反转前 8 字节 → 与 wmic/WMI Win32_ComputerSystemProduct.UUID 一致）。
/// None = 该板未编程 UUID（16 字节全 FF 或全 0）。
#[cfg(windows)]
fn smbios_system_uuid() -> Result<Option<String>, String> {
    use windows::Win32::System::SystemInformation::{GetSystemFirmwareTable, RSMB};
    unsafe {
        // GetSystemFirmwareTable(RSMB, 0, …)：raw SMBIOS 固件表。先探所需缓冲长度（免 admin）
        let need = GetSystemFirmwareTable(RSMB, 0, None);
        if need == 0 {
            return Ok(None);
        }
        let mut buf = vec![0u8; need as usize];
        let written = GetSystemFirmwareTable(RSMB, 0, Some(&mut buf));
        if written == 0 {
            return Ok(None);
        }
        buf.truncate(written as usize);
        if buf.len() < 8 {
            return Ok(None);
        }
        // 前 8 字节是 RAW_SMBIOS_DATA 头，结构条目流从偏移 8 开始
        let table = &buf[8..];
        let mut off = 0usize;
        while off + 4 <= table.len() {
            let typ = table[off];
            let len = table[off + 1] as usize;
            if typ == 127 || len < 4 {
                // 127 = 结构流结束哨兵；len<4 = 格式损坏，停下防越界
                break;
            }
            if typ == 1 && len >= 24 && off + 24 <= table.len() {
                // Type1 头部 4 + 4 个 1 字节字符串索引 = UUID 固定偏移 8..24
                if let Some(uuid) = canonical_uuid(&table[off + 8..off + 24]) {
                    return Ok(Some(uuid));
                }
            }
            // 跳到下一条：Length 之后是字符串区，双 0 结尾；SMBIOS 条目按偶数边界对齐
            let mut s = off + len;
            while s + 1 < table.len() && !(table[s] == 0 && table[s + 1] == 0) {
                s += 1;
            }
            let mut next = s + 2;
            if (next - off) & 1 == 1 {
                next += 1;
            }
            if next <= off {
                break; // 防死循环（损坏表）
            }
            off = next;
        }
        Ok(None)
    }
}

#[cfg(not(windows))]
fn smbios_system_uuid() -> Result<Option<String>, String> {
    Ok(None)
}

/// SMBIOS 时间字段（字节 0..8）为小端序：反转为网络序后按 UUID 标准加连字符。全 FF/全 0 = 缺失。
fn canonical_uuid(b: &[u8]) -> Option<String> {
    if b.len() != 16 || b.iter().all(|&x| x == 0xff) || b.iter().all(|&x| x == 0x00) {
        return None;
    }
    let mut c = [0u8; 16];
    c[0..8].copy_from_slice(&b[0..8]);
    c[0..8].reverse();
    c[8..16].copy_from_slice(&b[8..16]);
    let h: String = c.iter().map(|x| format!("{x:02x}")).collect();
    Some(format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    ))
}

/// 系统盘（SystemDrive 所在卷对应的物理盘）序列号：原生 IOCTL 两步（卷→盘号→序列号），不起外部进程。
/// 免 admin 靠的是句柄以 **0 访问权限**打开——卷/物理盘用 GENERIC_READ 打开需要管理员（实测非管理员
/// err=5 ACCESS_DENIED），而这里只发查询类 IOCTL、不读扇区，0 权限足够。
/// （旧 PowerShell 实现还有个 bug：`if($d)` 中盘号 0 被 PowerShell 判假，系统盘为 0 号的机器从没取到过序列号。）
/// 失败/空白（NVMe 未编程序列号、跨盘卷、策略限制等）→ None，由调用方降级 uuid-only。
#[cfg(windows)]
fn boot_disk_serial() -> Option<String> {
    unsafe { disk_serial(system_disk_number()?) }
}

/// 以 0 访问权限打开卷/物理盘（原因见 `boot_disk_serial`）。共享模式全开：别的进程正握着盘是常态。
/// `CreateFileW` 返回 `Result<HANDLE>`——windows-rs 已判 `INVALID_HANDLE_VALUE`，故 `ok()` 即有效句柄。
#[cfg(windows)]
unsafe fn open_zero_access(path: &str) -> Option<windows::Win32::Foundation::HANDLE> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_MODE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    CreateFileW(
        PCWSTR(wide.as_ptr()),
        0,
        FILE_SHARE_MODE(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0),
        None,
        OPEN_EXISTING,
        FILE_FLAGS_AND_ATTRIBUTES(0),
        None,
    )
    .ok()
}

/// 系统卷所在物理盘号：`\\.\C:` + IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS。
/// 卷字母取自 `SystemDrive`（缺省 C:），与旧 PowerShell 的 `$env:SystemDrive` 同源。
/// 跨盘卷（动态盘/存储池）会返回多个 extent，取首个——与 `Get-Partition` 的 DiskNumber 同解。
#[cfg(windows)]
unsafe fn system_disk_number() -> Option<u32> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Storage::FileSystem::IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS;
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::System::Ioctl::VOLUME_DISK_EXTENTS;

    let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
    let drive = if drive.ends_with(':') { drive } else { format!("{drive}:") };
    let h = open_zero_access(&format!(r"\\.\{drive}"))?;

    // 缓冲给足 512B（单个 extent 不到 32B），免得跨盘卷因缓冲不足报 ERROR_MORE_DATA
    let mut buf = [0u8; 512];
    let mut ret = 0u32;
    let r = DeviceIoControl(
        h,
        IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS,
        None,
        0,
        Some(buf.as_mut_ptr().cast()),
        buf.len() as u32,
        Some(&mut ret),
        None,
    );
    let _ = CloseHandle(h);
    r.ok()?;

    // 字段偏移用 offset_of! 取，不写魔数：Extents 含 LARGE_INTEGER（8 字节对齐），
    // 故首个 DiskNumber 落在偏移 8 而非 4
    let n_off = std::mem::offset_of!(VOLUME_DISK_EXTENTS, NumberOfDiskExtents);
    let e_off = std::mem::offset_of!(VOLUME_DISK_EXTENTS, Extents);
    let u32_at = |off: usize| -> Option<u32> {
        Some(u32::from_ne_bytes(buf.get(off..off + 4)?.try_into().ok()?))
    };
    if u32_at(n_off)? == 0 {
        return None;
    }
    u32_at(e_off)
}

/// 物理盘序列号：`\\.\PhysicalDriveN` + IOCTL_STORAGE_QUERY_PROPERTY(StorageDeviceProperty)。
/// 取 `SerialNumberOffset` 指向的 NUL 结尾 ANSI 串（与 WMI `Win32_DiskDrive.SerialNumber` 逐字节一致，
/// 探针已核）；部分盘带尾部空格，故 trim，空串 → None（降级 uuid-only）。
#[cfg(windows)]
unsafe fn disk_serial(disk: u32) -> Option<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::System::Ioctl::{
        PropertyStandardQuery, StorageDeviceProperty, IOCTL_STORAGE_QUERY_PROPERTY, STORAGE_DEVICE_DESCRIPTOR,
        STORAGE_PROPERTY_QUERY,
    };

    let h = open_zero_access(&format!(r"\\.\PhysicalDrive{disk}"))?;
    // 零值的 PropertyId/QueryType 恰好就是 StorageDeviceProperty + PropertyStandardQuery（枚举均为 0）
    let query = STORAGE_PROPERTY_QUERY {
        PropertyId: StorageDeviceProperty,
        QueryType: PropertyStandardQuery,
        AdditionalParameters: [0],
    };
    let mut buf = [0u8; 1024];
    let mut ret = 0u32;
    let r = DeviceIoControl(
        h,
        IOCTL_STORAGE_QUERY_PROPERTY,
        Some((&query as *const STORAGE_PROPERTY_QUERY).cast()),
        std::mem::size_of::<STORAGE_PROPERTY_QUERY>() as u32,
        Some(buf.as_mut_ptr().cast()),
        buf.len() as u32,
        Some(&mut ret),
        None,
    );
    let _ = CloseHandle(h);
    r.ok()?;

    let off_off = std::mem::offset_of!(STORAGE_DEVICE_DESCRIPTOR, SerialNumberOffset);
    let off = u32::from_ne_bytes(buf.get(off_off..off_off + 4)?.try_into().ok()?) as usize;
    if off == 0 {
        return None; // 0 = 该盘未提供序列号
    }
    let tail = buf.get(off..(ret as usize).max(off).min(buf.len()))?;
    let end = tail.iter().position(|&b| b == 0).unwrap_or(tail.len());
    let s = String::from_utf8_lossy(&tail[..end]);
    let s = s.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

#[cfg(not(windows))]
fn boot_disk_serial() -> Option<String> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// 指纹采集在启动路径上（`buildHeaders` 每个请求都 await 它），必须毫秒级完成：
    /// 旧实现冷启 powershell.exe 实测占 1.5–2.9s，退回去就等于把首屏 API 全按在指纹上。
    #[test]
    fn collect_raw_is_fast_and_wellformed() {
        let t = std::time::Instant::now();
        let raw = collect_raw().expect("采集失败");
        let ms = t.elapsed().as_millis();
        println!("collect_raw = {raw}  ({ms}ms)");
        assert!(raw.starts_with("v1|"), "格式不符: {raw}");
        assert!(raw.matches('|').count() == 2, "段数不符: {raw}");
        assert!(ms < 50, "耗时 {ms}ms，疑似退回到外部进程采集");
        // 序列号是可选段：本机应与 WMI 一致，但未编程序列号的盘合法为空，故只提示不断言
        if raw.ends_with('|') {
            println!("警告：未取到系统盘序列号，本次降级 uuid-only");
        }
    }
}
