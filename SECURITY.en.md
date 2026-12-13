# Security Policy

**English** | [简体中文](SECURITY.zh.md)

## Supported versions

| Version | Supported |
|---|---|
| Latest release (0.1.x) | ✅ Security fixes |
| Older versions | ❌ Please upgrade |

Windows 10/11 x64 only.

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's
[private vulnerability reporting / Security Advisory](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities)
to contact the maintainers privately, including:

- Affected version, reproduction steps, impact (file read / code execution / privilege escalation /
  key exposure, etc.)
- A minimal reproduction or PoC (no real user data or keys)
- Preferred credit (optional)

We confirm receipt within 7 days and publish an acknowledgement after the fix, if you agree.

## Security design (summary)

- **Local-only**: no accounts, cloud storage or telemetry; only AI requests reach the endpoint you configure.
- **Keys**: the API key lives in local WebView `localStorage` and is passed to the DSH child via an
  environment variable; the DSH plaintext patch stores variable names only.
- **Sandbox**: DSH is bounded by `workspace-write`; privileged actions require explicit user approval
  (valid for the current task).
- **Local services**: the Python sidecar listens on `127.0.0.1` only; path checks stay within the
  workspace/allowed directories.
- **Network**: the toolbox and local processing do not use the network; only AI requests and tools
  explicitly marked as online do.
- **Unsigned installer**: SmartScreen warns about an unknown publisher; download from this project's
  Releases and verify the SHA256.

## Known boundaries and residual risks

- The model endpoint is provided by the user; its privacy and security are determined by that provider.
- The app can drive Office/WPS via COM; only use the companion window and "open in real app" with
  trusted files.
- Third-party dependencies and bundled runtimes (Python / LibreOffice / Node / DSH / models) require
  upstream updates; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- This project ships no code signing or auto-update; distributors are responsible for their signing
  and update chain.

## Dependencies and supply chain

- Lock files (`pnpm-lock.yaml`, `Cargo.lock`, `requirements.txt`) must be committed.
- When upgrading dependencies, describe the version change and verification in the PR.
- Bundled runtimes are downloaded by setup scripts from official/upstream sources; verify the source
  and checksums.
