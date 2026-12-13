# 侧车（office_service）的测试

这些测试都在**真机**上跑，没有 CI 接线。改完 sidecar 手跑一遍。

| 文件 | 跑法 | 验什么 |
|---|---|---|
| `test_sidecar_smoke.py` | `..\..\bin\python-win-x64\python.exe tests/test_sidecar_smoke.py` | `convert` / `to-xlsm` / 退役 COM 命令、参数护栏 |
| `test_gongweidazi_xlsm.py` | `python -m pytest tests/test_gongweidazi_xlsm.py` | xlsx→xlsm 的 VBA 工程注入与安全扫描（纯库，用系统 python 就行） |

⚠️ 随包运行时**故意不带 pytest**（`requirements.txt` 只列 sidecar 跑起来真正要的那几件）。
第一份是**普通脚本**（`assert` + 退出码），第二份要 pytest，用系统 python 跑。

本机不再需要安装 Excel/WPS；所有 Office 转换走随包 LibreOffice。
