# -*- coding: utf-8 -*-
"""随包 LibreOffice 的**唯一调用点**（node 桥）。

为什么单独一层：`convert`（同族转换）、`legacy-to-x`、以及工具箱的
「Office → PDF / 图片」都要调它——**一条路只准有一份实现**，两处各写一遍必然漂
（客户端这边已经吃过「一个功能两个入口两个组件」的亏）。

引擎在**独立** `resources/office-runtime` 里（`@deepseek-ai/libreoffice-kit` + 原生包），
由 Rust 侧把 `node.exe` 与 `app/` 的路径经环境变量递进来
（`OFFICE_LO_NODE` / `OFFICE_LO_APP_DIR`）——侧车自己不去猜随包运行时在哪。

**转换矩阵由 kit 自己判**：它只认同族 + `→pdf` 那几格（`docx/xlsx/pptx → pdf` 是允许的，
`docx → doc` 这种输出旧格式的**会被它拒**）。这里不再挡一道——多一道只在报错文案上打转，
真正说话的是它，所以把它的原话透出来。
"""
from __future__ import annotations

import os
import pathlib
import subprocess

# ⚠️ `-e` 时**没有脚本名**：参数从 argv[1] 起（写成 slice(2) 会把 kit 路径吃掉，
#    报 ERR_UNSUPPORTED_ESM_URL_SCHEME——看着像 URL 有问题，其实是少取了一个）
_NODE_SCRIPT = """
const [kitUrl, src, dst] = process.argv.slice(1)
const { createConverter } = await import(kitUrl)
const conv = await createConverter({ timeoutMs: 120000 })
try {
  await conv.convert({ inputPath: src, outputPath: dst })
} finally {
  await conv.dispose?.()
}
"""


def available() -> bool:
    """随包运行时在不在（不在就别往下走，给一句人话）。"""
    return bool(os.environ.get("OFFICE_LO_NODE")) and bool(os.environ.get("OFFICE_LO_APP_DIR"))


def convert(src, dst, *, timeout: int = 180) -> str:
    """把 `src` 转成 `dst`（两者都是**绝对路径**，后缀决定目标格式）。返回产物路径。"""
    node = os.environ.get("OFFICE_LO_NODE", "")
    app_dir = os.environ.get("OFFICE_LO_APP_DIR", "")
    if not node or not app_dir:
        raise RuntimeError("没有随包运行时（找不到 LibreOffice 引擎），这一版还不能转换这种格式")
    kit = pathlib.Path(app_dir) / "node_modules" / "@deepseek-ai" / "libreoffice-kit" / "lib" / "index.js"
    if not kit.is_file():
        raise RuntimeError("随包运行时里没有 LibreOffice 引擎（libreoffice-kit 缺失）")
    src_q, dst_q = pathlib.Path(str(src)), pathlib.Path(str(dst))
    dst_q.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [node, "--input-type=module", "-e", _NODE_SCRIPT, kit.as_uri(), str(src_q), str(dst_q)],
        capture_output=True,
        cwd=app_dir,
        timeout=timeout,
    )
    if proc.returncode != 0 or not dst_q.is_file():
        err = ((proc.stderr or b"").decode("utf-8", "replace")
               + (proc.stdout or b"").decode("utf-8", "replace")).strip()
        raise RuntimeError("转换失败：" + (err[-300:] or "引擎没有产出文件"))
    return str(dst_q)
