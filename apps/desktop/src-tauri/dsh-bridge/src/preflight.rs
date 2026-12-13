//! 启动前把工作区**摆成沙箱立得起来的样子**。
//!
//! ## 为什么需要这一层（2026-10-01 挖到底的结论）
//!
//! 症状是这句，出现在**每一条命令**上，而界面上只看到「AI 什么都不会」：
//!
//! ```text
//! Error: SetNamedSecurityInfoW failed (Win32 5): grantWrite(<工作区>)
//! ```
//!
//! `Win32 5` = `ERROR_ACCESS_DENIED`。根因不在 dsh，也不在调用方是谁：
//! dsh 的沙箱授权要**一并写 DACL 和完整性标签**（`acl.ts` 的 `mergeAndApply`，
//! `DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION`），而
//! **写标签要 `WRITE_OWNER`**——dsh 自己的注释写得很明白：
//! 「owner-implicit rights cover only `READ_CONTROL` and `WRITE_DAC`」。
//!
//! 于是：**是属主也不够**。实测（本机，非提升）：
//!
//! | 路径 | `WRITE_DAC` | `WRITE_OWNER` |
//! |---|---|---|
//! | `%APPDATA%` / `%LOCALAPPDATA%`（用户配置目录） | OK | **OK** |
//! | `E:\SheetPilotData`（用户把数据根搬去的盘） | OK | **DENIED (5)** |
//! | `F:\`（整盘根） | DENIED | **DENIED (5)** |
//!
//! 差别来自 ACL：用户配置目录带显式的 `<用户>:(F)`，而数据盘通常只有
//! `Authenticated Users:(M)`——**Modify 不含 `WRITE_OWNER`**；链上唯一带 FullControl 的
//! 是 Administrators/SYSTEM，而非提升进程的令牌里 Administrators 是 **deny-only**（`attr=0x10`）。
//!
//! ⇒ 所以 `data_dir` 落在数据盘上时，沙箱**永远**立不起来。
//!
//! ## 前一版为什么没挡住
//!
//! 它只 `CreateFileW(WRITE_DAC | READ_CONTROL)`。这两个是**属主隐式就有**的，
//! 于是判据恒过、`pwsh` 照起、失败照样发生——自检成了摆设。判据必须换成
//! **沙箱真正需要的那一个**：`WRITE_OWNER`。
//!
//! ## 补授这件事合不合适
//!
//! 只动**调用方自己刚建出来的会话工作区**；属主是我们，所以 `WRITE_DAC` 在手，
//! 非提升也能改；授的是**当前登录用户自己的**完全控制（不放开给任何人），
//! 改成可继承 `(OI)(CI)`，让这一轮的子目录一并继承。幂等：已经有了就跳过。
//! 这与 dsh 自带 `diagnose-windows-sandbox-acl` 技能做的事一致。
//! 补不动（不是属主、只读卷、网络盘）就**如实报错并说清后果**——那一层不能省。

/// 确保工作区能被 dsh 的沙箱授权。
///
/// - `Ok(None)`：本来就够，什么都没动。
/// - `Ok(Some(note))`：补授过一次，`note` 是要如实告诉用户的那句话。
/// - `Err`：补不了，附**能照着做**的原因与出路。
#[cfg(windows)]
pub fn ensure_workspace_sandboxable(workspace: &str) -> Result<Option<String>, String> {
    if !std::path::Path::new(workspace).is_dir() {
        return Err(format!(
            "工作区不存在或不是目录：{workspace}\n（会话工作区应当在启动前就建好）"
        ));
    }

    if has_write_owner(workspace) {
        return Ok(None);
    }

    grant_self_full_control(workspace)?;

    // 补完必须**复验**：Skill 那边有一句写得很准——「trust verification records, never completed actions」。
    if has_write_owner(workspace) {
        Ok(Some(format!(
            "已为当前用户在会话工作区上补授「完全控制」：{workspace}"
        )))
    } else {
        Err(sandbox_blocked_message(
            workspace,
            "补授之后复查仍被拒",
        ))
    }
}

/// 非 Windows 上沙箱走的是别的后端（bwrap / Landlock / Seatbelt），没有这个前提。
#[cfg(not(windows))]
pub fn ensure_workspace_sandboxable(_workspace: &str) -> Result<Option<String>, String> {
    Ok(None)
}

/// 后果说清楚的那段话——用户看到的往往只有这一处，别把它写成错误码。
#[cfg(windows)]
fn sandbox_blocked_message(workspace: &str, why: &str) -> String {
    format!(
        "这个目录立不起沙箱，agent 的**所有命令**都会被拒，而界面上只会显示「什么都做不了」。\n\
  目录：{workspace}\n\
  原因：{why}——沙箱要写完整性标签，那需要对目录的 `WRITE_OWNER`；\
而数据盘上的目录通常只给 `Authenticated Users:(M)`（修改），**修改不含「更改所有者」**，\
属主身份也只隐式带来「读取权限」与「更改权限」，都不够。\n\
  怎么办：① 把数据根放到用户目录下（`%LOCALAPPDATA%` 那类，用户对自己目录有完全控制）；\
或 ② 手工给这个目录授「完全控制」（资源管理器 → 属性 → 安全 → 编辑）；\
或 ③ 用 dsh 自带的 `diagnose-windows-sandbox-acl` 技能诊断并修复。"
    )
}

/// 能不能拿到目录的 `WRITE_OWNER`（沙箱写完整性标签的**硬前提**）。
#[cfg(windows)]
fn has_write_owner(path: &str) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    };

    // 为什么是字面量而不是常量：这两个在 windows crate 里分散在 Security/Foundation 两处，
    // 引哪个都要多开 feature，而它们的值是 Win32 固定的。
    const WRITE_OWNER: u32 = 0x0008_0000;
    const READ_CONTROL: u32 = 0x0002_0000;

    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let opened = unsafe {
        CreateFileW(
            PCWSTR(wide.as_ptr()),
            WRITE_OWNER | READ_CONTROL,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            // 目录必须带这个标志，否则 CreateFileW 会当成文件打开失败
            FILE_FLAG_BACKUP_SEMANTICS,
            None,
        )
    };
    match opened {
        Ok(h) => {
            unsafe {
                let _ = CloseHandle(h);
            }
            true
        }
        Err(_) => false,
    }
}

/// 给**当前登录用户**在 `path` 上补一条可继承的完全控制 ACE（读-改-写合并，原有的显式 ACE 不丢）。
#[cfg(windows)]
fn grant_self_full_control(path: &str) -> Result<(), String> {
    use windows::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, HANDLE, HLOCAL, LocalFree};
    use windows::Win32::Security::Authorization::{
        EXPLICIT_ACCESS_W, GRANT_ACCESS, GetNamedSecurityInfoW, NO_MULTIPLE_TRUSTEE, SE_FILE_OBJECT,
        SetEntriesInAclW, SetNamedSecurityInfoW, TRUSTEE_IS_SID, TRUSTEE_IS_USER, TRUSTEE_W,
    };
    use windows::Win32::Security::{
        ACL, DACL_SECURITY_INFORMATION, GetTokenInformation, PSECURITY_DESCRIPTOR, PSID, SUB_CONTAINERS_AND_OBJECTS_INHERIT,
        TOKEN_QUERY, TOKEN_USER, TokenUser,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows::core::{PCWSTR, PWSTR};

    /// FILE_ALL_ACCESS：`STANDARD_RIGHTS_REQUIRED | SYNCHRONIZE | 0x1FF`。
    const FILE_ALL_ACCESS: u32 = 0x001F_01FF;

    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();

    unsafe {
        // ---- 当前用户是谁 ----
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)
            .map_err(|e| format!("取进程令牌失败：{e}"))?;
        let mut needed = 0u32;
        // 第一发故意问长度：拿 ERROR_INSUFFICIENT_BUFFER 顺手把缓冲区大小要出来
        let _ = GetTokenInformation(token, TokenUser, None, 0, &mut needed);
        let mut buf = vec![0u8; needed as usize];
        let filled = GetTokenInformation(
            token,
            TokenUser,
            Some(buf.as_mut_ptr().cast()),
            needed,
            &mut needed,
        );
        let _ = CloseHandle(token);
        filled.map_err(|e| format!("读令牌里的用户 SID 失败：{e}"))?;
        let user_sid: PSID = (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid;

        // ---- 现有的显式 DACL（拿它当底，合并而不是覆盖）----
        let mut old_dacl: *mut ACL = std::ptr::null_mut();
        let mut sd = PSECURITY_DESCRIPTOR::default();
        let got = GetNamedSecurityInfoW(
            PCWSTR(wide.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut old_dacl),
            None,
            &mut sd,
        );
        if got != ERROR_SUCCESS {
            return Err(format!("读目录现有权限失败：Win32 {}", got.0));
        }

        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: FILE_ALL_ACCESS,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: std::ptr::null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_USER,
                // TRUSTEE_IS_SID 时这个字段装的是 SID 指针，不是字符串
                ptstrName: PWSTR(user_sid.0.cast::<u16>()),
            },
        };

        let mut new_acl: *mut ACL = std::ptr::null_mut();
        let merged = SetEntriesInAclW(
            Some(&[entry]),
            if old_dacl.is_null() { None } else { Some(old_dacl) },
            &mut new_acl,
        );
        if merged != ERROR_SUCCESS {
            let _ = LocalFree(Some(HLOCAL(sd.0)));
            return Err(format!("合并权限条目失败：Win32 {}", merged.0));
        }

        let applied = SetNamedSecurityInfoW(
            PCWSTR(wide.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(new_acl),
            None,
        );
        let _ = LocalFree(Some(HLOCAL(new_acl.cast())));
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        if applied != ERROR_SUCCESS {
            return Err(format!("写目录权限失败：Win32 {}", applied.0));
        }
    }

    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// 用户配置目录（临时目录就在里面）本来就够，**不该被改动**。
    #[test]
    fn 临时目录本来就能过且不被改动() {
        let tmp = std::env::temp_dir().join(format!("dsh-acl-test-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let r = ensure_workspace_sandboxable(&tmp.to_string_lossy());
        let _ = std::fs::remove_dir_all(&tmp);
        assert!(matches!(r, Ok(None)), "临时目录应当无需补授：{r:?}");
    }

    /// 不存在的目录要报「不存在」，而不是笼统地报权限——否则排障时会往错方向查。
    #[test]
    fn 不存在的目录单独报() {
        let missing = std::env::temp_dir().join("dsh-acl-definitely-missing-xyz");
        let err = ensure_workspace_sandboxable(&missing.to_string_lossy()).unwrap_err();
        assert!(err.contains("不存在"), "应当是「不存在」而不是权限：{err}");
    }

    /// **判据必须是 WRITE_OWNER**：只查 WRITE_DAC 的话属主恒过，自检就成了摆设
    /// （这正是上一版没挡住那个失败的原因）。这里用盘根当反例——盘根属主是 SYSTEM、
    /// 对当前用户既没 WRITE_DAC 也没 WRITE_OWNER，所以我们连补都补不动，必须报错而不是放行。
    #[test]
    fn 补不动的位置必须报错而不是放行() {
        let Some(root) = std::env::var_os("SystemDrive") else {
            return;
        };
        let root = format!("{}\\", root.to_string_lossy());
        if !std::path::Path::new(&root).is_dir() {
            return;
        }
        // 已经够（比如这台机器是提升的）就没什么可断言的，跳过
        if has_write_owner(&root) {
            return;
        }
        let err = ensure_workspace_sandboxable(&root).expect_err("盘根不该能补授成功");
        assert!(
            err.contains("WRITE_OWNER") || err.contains("Win32"),
            "报错要指向真正的那个权利：{err}"
        );
    }
}
