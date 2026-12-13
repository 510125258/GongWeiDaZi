# 安全策略 / Security Policy

[English](SECURITY.en.md) | **简体中文**

## 支持范围

| 版本 | 支持 |
|---|---|
| 最新 Release（0.1.x） | ✅ 安全修复 |
| 更早版本 | ❌ 请先升级 |

仅支持 **Windows 10/11 x64**。

## 报告漏洞

**请不要开公开 issue。** 请使用 GitHub 的
[Private vulnerability reporting / Security Advisory](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities)
向维护者私下报告，并附：

- 影响版本、复现步骤、影响面（读文件 / 执行代码 / 越权 / 密钥泄露等）
- 最小复现或 PoC（不要包含真实用户数据或密钥）
- 你希望的署名方式（可选）

我们会在 7 天内确认收到，并在修复/缓解后公开致谢（如果你同意）。

## 安全设计（摘要）

- **纯本地**：没有账号、云端存储或遥测；只有 AI 请求访问用户配置的接口。
- **密钥**：API Key 存在本机 WebView `localStorage`，启动 DSH 时经子进程环境变量传入；
  DSH 的明文 patch 只写环境变量名。
- **沙箱**：DSH 以 `workspace-write` 为写边界；提权操作必须在弹窗中由用户批准（本次任务内有效）。
- **本地服务**：Python sidecar 只监听 `127.0.0.1`；路径校验限制在工作区/允许目录。
- **网络**：工具箱与本地处理不联网；AI 请求与明确标注联网的工具除外。
- **安装包未签名**：SmartScreen 会提示未知发布者；请从本项目 Release 下载并核对 SHA256。

## 已知边界与剩余风险

- 用户使用的模型接口由用户自行提供；接口的隐私与安全由其服务方决定。
- 应用可调用本机 Office/WPS 的 COM；请只对可信文件使用伴随窗与「真实打开」。
- 第三方依赖与随包运行时（Python / LibreOffice / Node / DSH / 模型）的安全问题需随上游升级；
  见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 本项目不提供代码签名与自动更新；分发者需自行承担签名与更新链路的责任。

## 依赖与供应链

- 锁文件（`pnpm-lock.yaml`、`Cargo.lock`、`requirements.txt`）必须提交。
- 升级依赖时请在 PR 中说明版本变化与验证方式。
- 随包运行时由 setup 脚本从官方/上游源下载；请核对下载来源与校验值。
