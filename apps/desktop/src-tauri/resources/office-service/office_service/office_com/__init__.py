"""真实预览 COM 适配器（三族 × 两套引擎，Adapter 模式）。

族：`sheet`（工作簿）/ `doc`（文档）/ `deck`（演示）——由**文件后缀**定（`family_of_path`）。
引擎：`excel`/`word`/`ppt`（MS Office 三个独立程序）+ `wps`（WPS 三族由后缀分派）。

无 pywin32 时服务仍可启动（COM_AVAILABLE=False）：detect-office 返回 false、real-open 报错。
"""
from .base import COM_AVAILABLE, ComAdapter, ComError, _progid_registered, family_of_path
from .factory import close_all, close_engine, close_workbook, detect_engines, engine_alive, get_adapter, read_snapshot, real_exec, real_open

__all__ = [
    "COM_AVAILABLE",
    "ComAdapter",
    "ComError",
    "family_of_path",
    "_progid_registered",
    "detect_engines",
    "engine_alive",
    "get_adapter",
    "read_snapshot",
    "real_open",
    "real_exec",
    "close_engine",
    "close_workbook",
    "close_all",
]
