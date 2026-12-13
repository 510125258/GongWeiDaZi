# -*- coding: utf-8 -*-
"""文件操作层（PDF 起步）：**纯确定性代码，不调任何模型**。

用途：C 端「工具箱」页那一格一格的按钮（合并/拆分/转图/加密…）——「别理解它，直接动它」。
与 AI 面板那条路互不干扰：面板管理解与改写内容，这里只管搬字节。

**为什么按路径传、不走 base64**：同机进程，一份 200MB 的 PDF 走 base64 会变成 266MB 的
JSON（现有 `convert` 那条路就是这样，小文件无所谓，大文件会顶爆）。这一族的入参与产出
都是**绝对路径**，字节从头到尾不进 JSON。

**许可**：pikepdf（MPL-2.0，qpdf）/ pypdfium2（Apache-2.0，PDFium）/ pypdf（BSD-3）/
Pillow（MIT-CMU）。**PyMuPDF 一个字节都不进**（AGPL）——见 docs/FREE-TOOLS-PLAN.md §三。

**实现出处**：这一层与 `promo/engine/office-service/office_service/office_lib.py` 里那套
是同一份语义（那边已真机验过），这里按客户端的约定重写：不带沙箱 shim，入参一律绝对路径。
"""
from __future__ import annotations

import io
import json
import math
import os
import pathlib
import re
import shutil
import tempfile
from copy import deepcopy

DAY_MS = 86_400_000
MAX_PARTS = 200          # 一次最多产出多少个文件（拆 500 份会把工作区与镜像线程撑坏）
_PDF_MAX_EDGE_PT = 14400  # PDF 自己的单页边长上限（留了点余量给纸张换算）


# ---------------------------------------------------------------------------
# 路径与临时件
# ---------------------------------------------------------------------------

def _under(path: pathlib.Path, root: str | None) -> bool:
    """路径是否在 root 之内。`root` 由**调用方**（客户端）给——服务端不猜数据根在哪。"""
    if not root:
        return True
    try:
        pathlib.Path(path).resolve().relative_to(pathlib.Path(root).resolve())
        return True
    except (ValueError, OSError):
        return False


def in_path(p, root: str | None = None) -> pathlib.Path:
    """输入文件：先看有没有，再看在不在允许的根之内。"""
    q = pathlib.Path(str(p))
    if not q.is_file():
        raise RuntimeError("文件不存在：%s" % p)
    if not _under(q, root):
        raise RuntimeError("这个路径不在允许的目录里：%s" % p)
    return q


def out_path(p, root: str | None = None) -> pathlib.Path:
    """输出文件：建父目录 + 同一道根闸。"""
    q = pathlib.Path(str(p))
    if not _under(q, root):
        raise RuntimeError("这个路径不在允许的目录里：%s" % p)
    q.parent.mkdir(parents=True, exist_ok=True)
    return q


class Scratch:
    """一趟请求一个临时目录，用完即删（中间件不回传、也不留在盘上）。"""

    def __init__(self, tag: str = "fileops"):
        self.dir = pathlib.Path(tempfile.mkdtemp(prefix="sp-%s-" % tag))

    def file(self, name: str) -> pathlib.Path:
        return self.dir / name

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        shutil.rmtree(self.dir, ignore_errors=True)
        return False


def _cap_outputs(n: int, what: str) -> None:
    if n > MAX_PARTS:
        raise RuntimeError("%s 会产出 %d 个文件（上限 %d）；先缩小范围再来。" % (what, n, MAX_PARTS))


# ---------------------------------------------------------------------------
# PDF 基础：打开 / 关 / 存 / 页号
# ---------------------------------------------------------------------------

def _pikepdf():
    import pikepdf
    return pikepdf


class _LazyPikepdf:
    """`pj.Name.MediaBox` 这种写法用——**属性访问时才 import**，与 `_pikepdf()` 同一个理由。"""
    def __getattr__(self, name):
        import pikepdf
        return getattr(pikepdf, name)


pj = _LazyPikepdf()


def _pdfium():
    import pypdfium2
    return pypdfium2


def _pypdf():
    import pypdf
    return pypdf


def _is_image_file(p) -> bool:
    """这份文件是不是**一张图片**（PIL 认得就算）。

    pikepdf 对「垃圾字节」与「改了名的 PNG」抛的是同一个 PdfError，而这两件事要给用户
    两句不同的话（「不是有效的 PDF」vs「图片请按图片处理」），靠类型分。"""
    try:
        from PIL import Image
        with Image.open(p) as im:
            return im.format is not None
    except Exception:  # noqa: BLE001
        return False


def open_pdf(path, root: str | None = None):
    """打开 PDF：**非 PDF / 已加密 / 没有页面各给独立报错**——笼统的「执行失败」用户看不出
    该换文件还是该输口令。返回 pikepdf 文档对象（页数 `len(doc.pages)`）。"""
    pikepdf = _pikepdf()
    p = in_path(path, root)
    try:
        doc = pikepdf.open(str(p))
    except pikepdf.PasswordError as e:
        raise RuntimeError("PDF 已加密，需要口令才能打开：%s" % path) from e
    except Exception as e:  # noqa: BLE001
        if _is_image_file(p):
            raise RuntimeError("不是 PDF 文件：%s（内容不是 PDF，别只看扩展名——图片请按图片处理）" % path) from e
        raise RuntimeError("不是有效的 PDF 文件：%s（%s）" % (path, e)) from e
    if len(doc.pages) == 0:
        doc.close()
        raise RuntimeError("PDF 里没有页面：%s" % path)
    return doc


def close(doc) -> None:
    """关文档。pikepdf 的 `close()` **幂等**，重复关是安全的。"""
    if doc is None:
        return
    doc.close()


def save_pdf(doc, out, root: str | None = None, release=()) -> str:
    """落盘 + 关文档。**先把 `release` 里那些源文件关掉再存**：目标路径可能就是其中一个
    （「改原件」那一档），而 qpdf 不许存回自己打开着的文件。"""
    for d in release:
        close(d)
    q = out_path(out, root)
    try:
        doc.save(str(q), compress_streams=True,
                 object_stream_mode=_pikepdf().ObjectStreamMode.generate)
    finally:
        close(doc)
    return str(q)


def parse_pages(spec, total: int, what: str = "pages") -> list:
    """页范围写法 → 0 基页号列表。`None` = 全部；支持 `1-3`、`5`、`1-3,7`、`3,1`（后者保序）。"""
    if spec is None:
        return list(range(total))
    if isinstance(spec, (list, tuple)):
        out = []
        for it in spec:
            out.extend(parse_pages(it, total, what))
        return out
    s = str(spec).strip()
    if not s or s.lower() in ("all", "*"):
        return list(range(total))
    out = []
    for part in re.split(r"[,，;；\s]+", s):
        if not part:
            continue
        m = re.fullmatch(r"(\d+)\s*[-~—]\s*(\d+)", part)
        if m:
            lo, hi = int(m.group(1)), int(m.group(2))
        elif part.isdigit():
            lo = hi = int(part)
        else:
            raise RuntimeError("%s 写法看不懂：%s（页号从 1 起，一段写 1-3，多段用逗号隔开）" % (what, part))
        step = 1 if hi >= lo else -1
        if min(lo, hi) < 1 or max(lo, hi) > total:
            raise RuntimeError("%s 超出范围：%s（这份 PDF 共 %d 页，页号从 1 起）" % (what, part, total))
        out.extend(range(lo, hi + step, step))
    if not out:
        raise RuntimeError("%s 没有解析出任何页" % what)
    return [p - 1 for p in out]


def _effective_rotation(page_obj) -> int:
    """页的**有效**旋转角：`/Rotate` 可写在页上、也可被页树继承，所以要往上找第一个带它的节点。"""
    node = page_obj
    for _ in range(32):
        if node is None:
            break
        r = node.get("/Rotate")
        if r is not None:
            return int(r) % 360
        node = node.get("/Parent")
    return 0


def page_size(page) -> list:
    """页的可见尺寸（pt），**算上 /Rotate**。"""
    box = [float(x) for x in page.MediaBox]
    w, h = round(box[2] - box[0], 1), round(box[3] - box[1], 1)
    return [h, w] if _effective_rotation(page.obj) % 180 == 90 else [w, h]


def _avoid_clobber(out: pathlib.Path, sources) -> pathlib.Path:
    """产物落在某个**输入文件**头上时让开——静默覆盖就是把用户的原件吃掉。"""
    srcs = set()
    for s in sources:
        try:
            srcs.add(pathlib.Path(str(s)).resolve())
        except OSError:
            pass
    if out.resolve() not in srcs:
        return out
    n = 1
    while True:
        cand = out.with_name("%s_out%d%s" % (out.stem, n, out.suffix))
        if cand.resolve() not in srcs and not cand.exists():
            return cand
        n += 1


def _avoid_existing(out: pathlib.Path) -> pathlib.Path:
    """产物名已经被**别的东西**占了就让开。

    与 `_avoid_clobber` 的分工：那个只管「别吃输入原件」，这个管「**别撞既有产物**」——
    LibreOffice **不肯覆盖**已存在的产物（它用 `wx` 打开，直接 EEXIST，抛出来的还是裸
    Node 栈）。同一个目录里 `a.doc` 与 `a.xls` 都往 `a.pdf` 上落、或者用户自己已经放了一份
    `a.pdf`，第二次转换就会撞上。**不删对方**——那份文件是谁的我们不知道。"""
    if not out.exists():
        return out
    n = 1
    while True:
        cand = out.with_name("%s_out%d%s" % (out.stem, n, out.suffix))
        if not cand.exists():
            return cand
        n += 1


def _default_dir(src, out_dir):
    return pathlib.Path(str(out_dir)) if out_dir else pathlib.Path(str(src)).parent


def _name_for(stem: str, index: int, width: int, suffix: str, ext: str) -> str:
    """产物的名字：`<前缀><序号补零><后缀>.<ext>`。给了后缀就不再加下划线——
    「第1页.pdf…」写 prefix="第"、suffix="页"，一次出来就是最终名字（拆完再改名会留下两代名字）。"""
    sep = "" if suffix else "_"
    return "%s%s%0*d%s.%s" % (stem, sep, width, index, suffix or "", ext)


# ---------------------------------------------------------------------------
# 公开操作
# ---------------------------------------------------------------------------

def pdf_info(path, root: str | None = None) -> dict:
    """PDF 概况：页数 / 前 20 页尺寸 / 有没有文本层（**没有文本层基本就是扫描件**）。

    文本层只看前 5 页——「整份都没有文本层」这份样本足够判，全量扫太贵。返回能返回就说明没加密。"""
    doc = open_pdf(path, root)
    try:
        sizes = [page_size(pg) for pg in doc.pages][:20]
        reader = _pypdf().PdfReader(str(in_path(path, root)))
        has_text = any((reader.pages[i].extract_text() or "").strip()
                       for i in range(min(5, len(reader.pages))))
        return {"pages": len(doc.pages), "sizes": sizes, "encrypted": False, "has_text": has_text}
    finally:
        close(doc)


def pdf_split(path, *, every=None, parts=None, ranges=None, max_mb=None,
              out_dir=None, prefix=None, suffix=None, root: str | None = None) -> list:
    """拆成多份 PDF，返回产物路径列表（按份序）。四种分法**给且只给一种**：

    - `every=N`：每 N 页一份
    - `parts=[1,2,3]`：各份的页数（合计必须等于总页数）
    - `ranges=["1-3","5"]`：每段一份（每段要**连续**；乱序重排是 pdf_transform 的活）
    - `max_mb=20`：按体积拆——一份装到超过这个大小就在**页边界**上断开（页本身不切）
    """
    pikepdf = _pikepdf()
    doc = open_pdf(path, root)
    try:
        total = len(doc.pages)
        given = [k for k, v in (("every", every), ("parts", parts), ("ranges", ranges), ("max_mb", max_mb))
                 if v is not None]
        if len(given) != 1:
            raise RuntimeError("要在 every / parts / ranges / max_mb 里选一种分法（现在给了 %d 种）" % len(given))
        if every is not None:
            n = int(every)
            if n < 1:
                raise RuntimeError("every 要 ≥1（现在是 %s）" % every)
            groups = [list(range(i, min(i + n, total))) for i in range(0, total, n)]
        elif parts is not None:
            sizes = [int(x) for x in parts]
            if any(s < 1 for s in sizes):
                raise RuntimeError("parts 里每一项都要 ≥1：%s" % parts)
            if sum(sizes) != total:
                raise RuntimeError("parts 合计 %d 页，与这份 PDF 的 %d 页对不上" % (sum(sizes), total))
            groups, at = [], 0
            for s in sizes:
                groups.append(list(range(at, at + s)))
                at += s
        elif max_mb is not None:
            limit = float(max_mb) * 1024 * 1024
            if limit <= 0:
                raise RuntimeError("max_mb 要 >0（现在是 %s）" % max_mb)
            # 按**每页平均体积**估，再按页边界收口：一页本身超过上限时它独占一份
            per = os.path.getsize(str(in_path(path, root))) / max(1, total)
            take = max(1, int(limit // max(1.0, per)))
            groups = [list(range(i, min(i + take, total))) for i in range(0, total, take)]
        else:
            groups = [parse_pages(spec, total, "ranges") for spec in ranges]
        for g in groups:
            if not g:
                raise RuntimeError("拆出了空的一份，检查分法参数")
            if g != list(range(g[0], g[-1] + 1)):
                raise RuntimeError("要拆的每一份都得是**连续升序**的一段页；按新顺序重排用 pdf_transform")
        _cap_outputs(len(groups), "这次拆分")

        src = in_path(path, root)
        base = _default_dir(src, out_dir)
        stem = str(prefix) if prefix else src.stem
        tail = str(suffix) if suffix else ""
        width = max(2, len(str(len(groups))))
        outs = []
        for i, g in enumerate(groups, start=1):
            new = pikepdf.new()
            new.pages.extend(doc.pages[g[0]:g[-1] + 1])
            outs.append(save_pdf(new, base / _name_for(stem, i, width, tail, "pdf"), root))
        return outs
    finally:
        close(doc)


def pdf_merge(paths, *, pages=None, out=None, root: str | None = None) -> str:
    """把多份 PDF 按给定顺序拼成一份。`pages` 可给一个与 paths **等长**的页范围列表
    （`None` = 那份全取）：`["1-2", None, "3"]`——**允许乱序**（合并本来就是重排的好机会）。"""
    if not paths:
        raise RuntimeError("至少要给一份 PDF")
    if pages is not None and len(pages) != len(paths):
        raise RuntimeError("pages 有 %d 项，与 %d 份 PDF 对不上（不限页的那份写 None）" % (len(pages), len(paths)))
    pikepdf = _pikepdf()
    srcs = [open_pdf(p, root) for p in paths]
    try:
        picks = []
        for doc, spec in zip(srcs, pages if pages is not None else [None] * len(srcs)):
            picks.append((doc, parse_pages(spec, len(doc.pages), "pages")))
        out_doc = pikepdf.new()
        for doc, g in picks:
            i = 0
            while i < len(g):                      # 连续的一段整段搬（页对象连批注与链接一起过去）
                j = i
                while j + 1 < len(g) and g[j + 1] == g[j] + 1:
                    j += 1
                out_doc.pages.extend(doc.pages[g[i]:g[j] + 1])
                i = j + 1
        first = pathlib.Path(str(paths[0]))
        target = pathlib.Path(str(out)) if out else first.parent / ("%s_merged.pdf" % first.stem)
        return save_pdf(out_doc, _avoid_clobber(target, paths), root)
    finally:
        for d in srcs:
            close(d)


def pdf_transform(path, *, rotate=None, delete=None, reorder=None, out=None, root: str | None = None) -> str:
    """整份 PDF 的结构改动，**按 删 → 排 → 转 的次序落**：

    - `delete="1,3"`：删掉这几页
    - `reorder=[3,1,2]`：按这个顺序重排**剩下的**页（一页不落、一页不重）
    - `rotate={"pages":"1-3","angle":90}`：把这几页转 90/180/270（可给一组，按顺序叠加）
    """
    pikepdf = _pikepdf()
    doc = open_pdf(path, root)
    try:
        total = len(doc.pages)
        keep = list(range(total))
        if delete is not None:
            drop = set(parse_pages(delete, total, "delete"))
            if len(drop) >= total:
                raise RuntimeError("delete 要把 %d 页全删光了（那样这份 PDF 就没有页面了）" % total)
            keep = [i for i in keep if i not in drop]
        if reorder is not None:
            order = parse_pages(reorder, total, "reorder")
            if sorted(order) != sorted(keep):
                raise RuntimeError("reorder 要**原样点到剩下的 %d 页**（一页不落、一页不重）：现在的写法给出 %d 页"
                                   % (len(keep), len(order)))
            keep = order
        rotate_list = rotate if isinstance(rotate, list) else ([rotate] if rotate else [])
        turns = []
        for r in rotate_list:
            angle = int((r or {}).get("angle", 0))
            if angle % 90:
                raise RuntimeError("rotate 的 angle 只能是 90 的整数倍（现在是 %s）" % angle)
            turns.append((set(parse_pages((r or {}).get("pages"), total, "rotate 的 pages")), angle % 360))

        new = pikepdf.new()
        for i in keep:
            new.pages.append(doc.pages[i])
        for pos, i in enumerate(keep):
            a = sum(ang for pages_set, ang in turns if i in pages_set)
            if a:
                # 写**有效值**：/Rotate 可能继承自页树，搬进新文档后继承断了，直接叠会转出 450°
                new.pages[pos].obj["/Rotate"] = (_effective_rotation(doc.pages[i]) + a) % 360
        src = pathlib.Path(str(path))
        target = pathlib.Path(str(out)) if out else src.parent / ("%s_transformed.pdf" % src.stem)
        return save_pdf(new, _avoid_clobber(target, [path]), root, release=(doc,))
    finally:
        close(doc)


def pdf_to_images(path, *, fmt="png", dpi=150, pages=None, out_dir=None, prefix=None,
                  suffix=None, root: str | None = None) -> list:
    """PDF 每页渲染成一张图片，返回产物路径列表（按页序）。`dpi` 是清晰度旋钮（缺省 150）。"""
    pdfium = _pdfium()
    from PIL import Image  # noqa: F401  落盘统一走 PIL（一条口径，png/jpg 也走它）
    ext, pil_fmt = img_fmt(fmt)
    doc = open_pdf(path, root)
    try:
        picks = parse_pages(pages, len(doc.pages), "pages")
        _cap_outputs(len(picks), "这次转图片")
        src = in_path(path, root)
        base = _default_dir(src, out_dir)
        stem = str(prefix) if prefix else src.stem
        tail = str(suffix) if suffix else ""
        width = max(2, len(str(len(doc.pages))))
        outs = []
        raster = pdfium.PdfDocument(str(src))
        try:
            scale = int(dpi) / 72.0            # PDF 的点是 1/72 英寸
            for pno in picks:
                q = out_path(base / _name_for(stem, pno + 1, width, tail, ext), root)
                bitmap = raster[pno].render(scale=scale)
                try:
                    flatten(bitmap.to_pil()).save(str(q), pil_fmt)
                finally:
                    bitmap.close()
                outs.append(str(q))
            return outs
        finally:
            raster.close()
    finally:
        close(doc)


def pdf_extract_text(path, *, pages=None, root: str | None = None) -> str:
    """抽 PDF 的**文本层**（免费、逐字准确），返回拼好的纯文本。

    **有文本层的 PDF 不该走视觉识别**——那份文件里本来就写着字。抽不出（扫描件）时返回
    **空串、不抛错**：接下来是告诉用户「这份是扫描件」还是别的办法，由调用方决定。"""
    doc = open_pdf(path, root)
    try:
        picks = parse_pages(pages, len(doc.pages), "pages")
    finally:
        close(doc)
    reader = _pypdf().PdfReader(str(in_path(path, root)))
    return "\n".join((reader.pages[i].extract_text() or "") for i in picks).strip()


def pdf_compress(path, *, out=None, root: str | None = None) -> str:
    """压缩：**只做结构性的**（对象流 + 去重 + 未压缩流压缩），不动图片。

    为什么不重采样图片：那要把每页重新渲染再拼回去，字体、书签、注释一起遭殃，换来的
    体积收益还不稳定。要更小就让用户自己降 dpi 重新出图。"""
    doc = open_pdf(path, root)
    try:
        src = pathlib.Path(str(path))
        target = pathlib.Path(str(out)) if out else src.parent / ("%s_compressed.pdf" % src.stem)
        return save_pdf(doc, _avoid_clobber(target, [path]), root)
    finally:
        close(doc)


def pdf_encrypt(path, *, user_password=None, owner_password=None, out=None,
                allow_print=True, allow_copy=False, root: str | None = None) -> str:
    """加密（AES-256）。**用户口令**决定打开文件要不要输；**所有者口令**决定权限位。"""
    pikepdf = _pikepdf()
    if not user_password and not owner_password:
        raise RuntimeError("加密至少要给一个口令（user_password 或 owner_password）")
    doc = open_pdf(path, root)
    try:
        src = pathlib.Path(str(path))
        target = pathlib.Path(str(out)) if out else src.parent / ("%s_encrypted.pdf" % src.stem)
        q = out_path(_avoid_clobber(target, [path]), root)
        perms = pikepdf.Permissions(extract=bool(allow_copy), print_lowres=bool(allow_print),
                                    print_highres=bool(allow_print), modify_annotation=False,
                                    modify_other=False)
        doc.save(str(q), encryption=pikepdf.Encryption(
            user=str(user_password or ""), owner=str(owner_password or user_password or ""),
            R=6, allow=perms))
    finally:
        close(doc)
    return str(q)


def pdf_decrypt(path, *, password="", out=None, root: str | None = None) -> str:
    """解密：用 `password` 打开之后**另存一份不带加密的**（口令不对时明确报错）。"""
    pikepdf = _pikepdf()
    p = in_path(path, root)
    try:
        doc = pikepdf.open(str(p), password=str(password or ""))
    except pikepdf.PasswordError as e:
        raise RuntimeError("口令不对，打不开这份 PDF") from e
    try:
        src = pathlib.Path(str(path))
        target = pathlib.Path(str(out)) if out else src.parent / ("%s_decrypted.pdf" % src.stem)
        return save_pdf(doc, _avoid_clobber(target, [path]), root)
    finally:
        close(doc)


def img_fmt(fmt) -> tuple:
    """图片格式名归一：返回 (后缀, PIL 格式名)；不在白名单当场报错。"""
    e = str(fmt or "").strip().lower().lstrip(".")
    table = {"png": ("png", "PNG"), "jpg": ("jpg", "JPEG"), "jpeg": ("jpg", "JPEG"),
             "webp": ("webp", "WEBP"), "bmp": ("bmp", "BMP"), "tif": ("tif", "TIFF"),
             "tiff": ("tif", "TIFF")}
    if e not in table:
        raise RuntimeError("不认识的图片格式：%s（可用 %s）" % (fmt, "/".join(sorted(table))))
    return table[e]


def flatten(im):
    """压成 RGB：PDF 与 JPEG 都没有 alpha，直接 convert 会把透明处压成**黑**，
    所以带 alpha 的先垫一层白底再贴。"""
    from PIL import Image

    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[-1])
        return bg
    return im.convert("RGB")


def images_to_pdf(paths, *, out=None, page_size="auto", orientation="auto",
                  margin=0, root: str | None = None) -> str:
    """把多张图片按顺序合成一份 PDF。

    `page_size="auto"`（缺省）= 每页跟这张图一样大（物理尺寸 = 像素 ÷ 图片自带 dpi，没有就按 96 算）；
    也可以给 `"a3"/"a4"/"a5"/"letter"` 或 `[宽, 高]`（pt）——那时图片等比缩放放进去、四周留 `margin`（pt）。"""
    from PIL import Image

    if not paths:
        raise RuntimeError("至少要给一张图片")
    pikepdf = _pikepdf()
    ims = []
    try:
        for p in paths:
            q = in_path(p, root)
            im = Image.open(str(q))
            im.load()
            ims.append(flatten(im))
        doc = pikepdf.new()
        for im in ims:
            box = _page_box_for(im, page_size, orientation, margin)
            page = doc.add_blank_page(page_size=(box[0], box[1]))
            with Scratch("img2pdf") as sc:
                tmp = sc.file("page.jpg")
                _fit_on_page(im, box, margin).save(str(tmp), "JPEG", quality=92)
                page.obj["/Resources"] = pikepdf.Dictionary({
                    "/XObject": pikepdf.Dictionary({"/Im0": _embed_jpeg(doc, tmp)})})
                w = box[0] - 2 * margin
                h = box[1] - 2 * margin
                page.obj["/Contents"] = doc.make_stream(
                    ("q %.4f 0 0 %.4f %.4f %.4f cm /Im0 Do Q" % (w, h, margin, margin)).encode())
        first = pathlib.Path(str(paths[0]))
        target = pathlib.Path(str(out)) if out else first.parent / ("%s_images.pdf" % first.stem)
        return save_pdf(doc, _avoid_clobber(target, paths), root)
    finally:
        for im in ims:
            try:
                im.close()
            except Exception:  # noqa: BLE001
                pass


_PAPERS = {"a3": (841.89, 1190.55), "a4": (595.28, 841.89), "a5": (419.53, 595.28),
           "letter": (612.0, 792.0)}


def _page_box_for(im, page_size, orientation, margin) -> tuple:
    """算出这一页的纸面（pt）：`auto` 跟着图走（像素 ÷ dpi → pt），点名纸张则查表。"""
    margin = float(margin or 0)
    if isinstance(page_size, (list, tuple)) and len(page_size) == 2:
        w, h = float(page_size[0]), float(page_size[1])
    elif str(page_size or "auto").lower() == "auto":
        dpi = (im.info.get("dpi") or (96, 96))[0] or 96
        w = im.width / float(dpi) * 72.0
        h = im.height / float(dpi) * 72.0
    else:
        key = str(page_size).strip().lower()
        if key not in _PAPERS:
            raise RuntimeError("不认识的纸张：%s（可用 auto / %s / [宽, 高]）" % (page_size, "/".join(_PAPERS)))
        w, h = _PAPERS[key]
    orient = str(orientation or "auto").lower()
    if orient == "auto":
        orient = "landscape" if im.width > im.height else "portrait"
    if orient == "landscape" and h > w:
        w, h = h, w
    if orient == "portrait" and w > h:
        w, h = h, w
    if w > _PDF_MAX_EDGE_PT or h > _PDF_MAX_EDGE_PT:
        raise RuntimeError("纸面 %.0f×%.0fpt 超过 PDF 的单页边长上限（%dpt）" % (w, h, _PDF_MAX_EDGE_PT))
    return (w, h)


def _fit_on_page(im, box, margin):
    """等比缩放着放进 (box - 2*margin) 里，白底（PDF 与 JPEG 都没有 alpha）。"""
    from PIL import Image

    avail_w = max(1, int(round((box[0] - 2 * margin) / 72.0 * 96)))
    avail_h = max(1, int(round((box[1] - 2 * margin) / 72.0 * 96)))
    scale = min(avail_w / im.width, avail_h / im.height)
    if abs(scale - 1.0) > 0.001:
        im = im.resize((max(1, int(im.width * scale)), max(1, int(im.height * scale))), Image.LANCZOS)
    bg = Image.new("RGB", (avail_w, avail_h), (255, 255, 255))
    bg.paste(im, ((avail_w - im.width) // 2, (avail_h - im.height) // 2))
    return bg


def _embed_jpeg(doc, path):
    """把一张 JPEG 作为 XObject 嵌进文档（PDF 的 DCTDecode 就是 JPEG 本体，不必重新编码）。"""
    pikepdf = _pikepdf()
    from PIL import Image

    with Image.open(str(path)) as im:
        w, h = im.size
    data = pathlib.Path(str(path)).read_bytes()
    stream = doc.make_stream(data)
    stream["/Type"] = pikepdf.Name("/XObject")
    stream["/Subtype"] = pikepdf.Name("/Image")
    stream["/Width"] = w
    stream["/Height"] = h
    stream["/ColorSpace"] = pikepdf.Name("/DeviceRGB")
    stream["/BitsPerComponent"] = 8
    stream["/Filter"] = pikepdf.Name("/DCTDecode")
    return stream


# ---------------------------------------------------------------------------
# 图片操作（P1b）：转换 / 改尺寸 / 压缩 / 灰度 / 拼接 / 拼图 / 切片 / 九宫格切分 / 裁切 / 去边
#
# 全部走 **Pillow**（MIT-CMU，已在包里）。
#
# ⚠️ **HEIC 不做**：唯一现成的解码器是 libheif，而它是 **LGPL-3.0**（与「闭源商用只留宽松
# 许可」这条相冲，见 docs/FREE-TOOLS-PLAN.md §三）；Windows 自带的 HEIC 编解码只能经
# WIC/WinRT 那套 COM 接口拿，pywin32 不暴露它。所以 HEIC 的入口**先不给**——免得用户拿到
# 一句看不懂的错。将来要做，先把这条许可与接口问题解决掉。
# ---------------------------------------------------------------------------

_BG_CACHE: dict = {}


def _bg_color(bg) -> tuple:
    """`#rrggbb` / 颜色名 → RGB。不认就报错，别默默给黑底。"""
    from PIL import ImageColor

    key = str(bg or "#ffffff")
    if key not in _BG_CACHE:
        try:
            _BG_CACHE[key] = ImageColor.getrgb(key)
        except ValueError as e:
            raise RuntimeError("背景色看不懂：%s（用 #rrggbb 或颜色名）" % bg) from e
    return _BG_CACHE[key]


def _load(im_path, root):
    """打开一张图并读进内存。`load()` 之后就与文件无关了——Windows 上句柄早放掉，
    后面写同名产物（改原件那一档）才不会撞锁。"""
    from PIL import Image

    q = in_path(im_path, root)
    im = Image.open(str(q))
    im.load()
    return q, im


def _sibling_out(src: pathlib.Path, out_dir, root, ext: str, srcs=None) -> pathlib.Path:
    """同级产出：`<st>.png`，撞上输入就自动让开成 `<st>_out1.png`。"""
    base = _default_dir(src, out_dir)
    return out_path(_avoid_clobber(base / ("%s.%s" % (src.stem, ext)), srcs or [src]), root)


def image_convert(paths, *, fmt="png", out_dir=None, root: str | None = None) -> list:
    """格式互转（png / jpg / webp / bmp / tiff）。**带 alpha 的转 jpg/bmp 先垫白底**（不然透明处变黑）。"""
    ext, pil_fmt = img_fmt(fmt)
    outs = []
    for p in paths:
        src, im = _load(p, root)
        try:
            out = _sibling_out(src, out_dir, root, ext, [p])
            (flatten(im) if pil_fmt in ("JPEG", "BMP") else im).save(str(out), pil_fmt)
            outs.append(str(out))
        finally:
            im.close()
    return outs


def image_resize(paths, *, width=None, height=None, percent=None, out_dir=None,
                 root: str | None = None) -> list:
    """改尺寸。三种给法**选一种**：`width` / `height`（另一边等比）或 `percent`（如 50）。"""
    from PIL import Image

    given = [k for k, v in (("width", width), ("height", height), ("percent", percent)) if v]
    if len(given) != 1:
        raise RuntimeError("width / height / percent 三选一（现在给了 %d 种）" % len(given))
    outs = []
    for p in paths:
        src, im = _load(p, root)
        try:
            if percent:
                f = float(percent) / 100.0
                if f <= 0:
                    raise RuntimeError("percent 要 >0（现在是 %s）" % percent)
                size = (max(1, int(im.width * f)), max(1, int(im.height * f)))
            elif width:
                w = int(width)
                size = (w, max(1, int(im.height * w / im.width)))
            else:
                h = int(height)
                size = (max(1, int(im.width * h / im.height)), h)
            out = _sibling_out(src, out_dir, root, (src.suffix.lstrip(".").lower() or "png"), [p])
            im.resize(size, Image.LANCZOS).save(str(out))
            outs.append(str(out))
        finally:
            im.close()
    return outs


def image_compress(paths, *, quality=85, max_side=None, out_dir=None, root: str | None = None) -> list:
    """压缩：JPEG 降质量、PNG 走 optimize，可顺带把长边限到 `max_side`。**格式不变**。"""
    from PIL import Image

    q = int(quality)
    if not 1 <= q <= 100:
        raise RuntimeError("quality 要在 1..100（现在是 %s）" % quality)
    outs = []
    for p in paths:
        src, im = _load(p, root)
        try:
            ext = src.suffix.lstrip(".").lower() or "png"
            if max_side and max(im.size) > int(max_side):
                f = int(max_side) / max(im.size)
                im = im.resize((max(1, int(im.width * f)), max(1, int(im.height * f))), Image.LANCZOS)
            out = _sibling_out(src, out_dir, root, ext, [p])
            if ext in ("jpg", "jpeg"):
                flatten(im).save(str(out), "JPEG", quality=q, optimize=True)
            elif ext == "png":
                im.save(str(out), "PNG", optimize=True)
            else:
                im.save(str(out), optimize=True)
            outs.append(str(out))
        finally:
            im.close()
    return outs


def image_grayscale(paths, *, out_dir=None, root: str | None = None) -> list:
    """转黑白（灰度）。"""
    outs = []
    for p in paths:
        src, im = _load(p, root)
        try:
            ext = src.suffix.lstrip(".").lower() or "png"
            out = _sibling_out(src, out_dir, root, ext, [p])
            im.convert("L").save(str(out))
            outs.append(str(out))
        finally:
            im.close()
    return outs


def image_concat(paths, *, axis="vertical", gap=0, bg="#ffffff", align="center",
                 out=None, root: str | None = None) -> str:
    """多图拼长图：`axis="vertical"` 纵向（默认，长图就是它）/ `"horizontal"` 横向。

    `gap` 是图与图之间的留白（px），`bg` 是留白的底色。横向拼接时高度不齐的按 `align`
    对齐（center/start/end）——不拉伸，拉伸会把海报上的人拉变形。"""
    from PIL import Image

    if len(paths) < 2:
        raise RuntimeError("拼接至少要两张图")
    if axis not in ("vertical", "horizontal"):
        raise RuntimeError("axis 只能是 vertical 或 horizontal（现在是 %s）" % axis)
    gap = int(gap or 0)
    if gap < 0:
        raise RuntimeError("gap 不能是负数")
    ims, srcs = [], []
    try:
        for p in paths:
            src, im = _load(p, root)
            srcs.append(src)
            ims.append(flatten(im))
        if axis == "vertical":
            w = max(i.width for i in ims)
            h = sum(i.height for i in ims) + gap * (len(ims) - 1)
            canvas = Image.new("RGB", (w, h), _bg_color(bg))
            y = 0
            for im in ims:
                x = 0 if align == "start" else (w - im.width if align == "end" else (w - im.width) // 2)
                canvas.paste(im, (x, y))
                y += im.height + gap
        else:
            h = max(i.height for i in ims)
            w = sum(i.width for i in ims) + gap * (len(ims) - 1)
            canvas = Image.new("RGB", (w, h), _bg_color(bg))
            x = 0
            for im in ims:
                y = 0 if align == "start" else (h - im.height if align == "end" else (h - im.height) // 2)
                canvas.paste(im, (x, y))
                x += im.width + gap
        target = pathlib.Path(str(out)) if out else srcs[0].parent / ("%s_%s.jpg" % (srcs[0].stem, "long" if axis == "vertical" else "wide"))
        q = out_path(_avoid_clobber(target, srcs), root)
        canvas.save(str(q), "JPEG", quality=92)
        return str(q)
    finally:
        for im in ims:
            im.close()


def image_grid(paths, *, cols=None, gap=0, bg="#ffffff", cell=None, out=None,
               root: str | None = None) -> str:
    """拼图 / 九宫格：把多张图摆成网格。`cols` 不给就取 `ceil(sqrt(n))`；
    `cell` 给了就先把每张缩进 `cell×cell` 的方格（等比，不裁剪）。"""
    from PIL import Image
    import math

    if not paths:
        raise RuntimeError("至少要给一张图")
    n = len(paths)
    cols = int(cols) if cols else max(1, math.ceil(math.sqrt(n)))
    rows = max(1, math.ceil(n / cols))
    gap = int(gap or 0)
    ims, srcs = [], []
    try:
        for p in paths:
            src, im = _load(p, root)
            srcs.append(src)
            ims.append(flatten(im))
        cw = int(cell) if cell else max(i.width for i in ims)
        ch = int(cell) if cell else max(i.height for i in ims)
        if cw <= 0 or ch <= 0:
            raise RuntimeError("格子的边长要 >0")
        canvas = Image.new("RGB", (cols * cw + gap * (cols - 1), rows * ch + gap * (rows - 1)), _bg_color(bg))
        for k, im in enumerate(ims):
            tile = im
            if im.width > cw or im.height > ch:
                f = min(cw / im.width, ch / im.height)          # 只缩小、不放大（放大只会糊）
                tile = im.resize((max(1, int(im.width * f)), max(1, int(im.height * f))), Image.LANCZOS)
            r, c = divmod(k, cols)
            x = c * (cw + gap) + (cw - tile.width) // 2
            y = r * (ch + gap) + (ch - tile.height) // 2
            canvas.paste(tile, (x, y))
        target = pathlib.Path(str(out)) if out else srcs[0].parent / ("%s_grid.jpg" % srcs[0].stem)
        q = out_path(_avoid_clobber(target, srcs), root)
        canvas.save(str(q), "JPEG", quality=92)
        return str(q)
    finally:
        for im in ims:
            im.close()


def image_slice(path, *, every_px=None, parts=None, axis="vertical", out_dir=None,
                prefix=None, suffix=None, root: str | None = None) -> list:
    """长图切片：按**每片多少像素**（`every_px`）或**切几片**（`parts`）切开，两种选一种。

    切的是**原尺寸**（不缩放），所以片与片拼回去就是原图——判据也是这么立的。"""
    if (every_px is None) == (parts is None):
        raise RuntimeError("every_px 与 parts 选一种给（现在给了 %s）" % ("两种" if every_px is not None else "零种"))
    src, im = _load(path, root)
    try:
        vertical = axis != "horizontal"
        total = im.height if vertical else im.width
        if parts:
            k = int(parts)
            if k < 1:
                raise RuntimeError("parts 要 ≥1（现在是 %s）" % parts)
            step = -(-total // k)                                   # 向上取整
        else:
            step = int(every_px)
            if step < 1:
                raise RuntimeError("every_px 要 ≥1（现在是 %s）" % every_px)
        bounds = [(i, min(i + step, total)) for i in range(0, total, step)]
        _cap_outputs(len(bounds), "这次切片")
        ext = (src.suffix.lstrip(".").lower() or "png")
        base = _default_dir(src, out_dir)
        stem = str(prefix) if prefix else src.stem
        width = max(2, len(str(len(bounds))))
        outs = []
        for i, (a, b) in enumerate(bounds, start=1):
            box = (0, a, im.width, b) if vertical else (a, 0, b, im.height)
            q = out_path(base / _name_for(stem, i, width, str(suffix) if suffix else "", ext), root)
            im.crop(box).save(str(q))
            outs.append(str(q))
        return outs
    finally:
        im.close()


def image_grid_split(path, *, rows=3, cols=3, out_dir=None, prefix=None,
                     root: str | None = None) -> list:
    """九宫格切分（`rows×cols`，默认 3×3）。**按像素均分**，余数留在最后一行/列。"""
    src, im = _load(path, root)
    try:
        r, c = int(rows), int(cols)
        if r < 1 or c < 1:
            raise RuntimeError("rows / cols 都要 ≥1（现在是 %s×%s）" % (rows, cols))
        _cap_outputs(r * c, "这次切分")
        ext = (src.suffix.lstrip(".").lower() or "png")
        base = _default_dir(src, out_dir)
        stem = str(prefix) if prefix else src.stem
        width = max(2, len(str(r * c)))
        outs, k = [], 0
        for ri in range(r):
            y0, y1 = ri * im.height // r, (ri + 1) * im.height // r
            for ci in range(c):
                x0, x1 = ci * im.width // c, (ci + 1) * im.width // c
                k += 1
                q = out_path(base / _name_for(stem, k, width, "", ext), root)
                im.crop((x0, y0, x1, y1)).save(str(q))
                outs.append(str(q))
        return outs
    finally:
        im.close()


def image_crop(path, *, box=None, aspect=None, size=None, anchor="center", out=None,
               root: str | None = None) -> str:
    """裁切。三种给法选一种：

    - `box=[x, y, 宽, 高]`：按像素**精确**取一块（左上角原点）
    - `aspect="3:4"`：按比例从中间（或 `anchor`）取最大的一块
    - `size=[宽, 高]`：取指定像素尺寸的一块（不缩放，只取）
    """
    src, im = _load(path, root)
    try:
        given = [k for k, v in (("box", box), ("aspect", aspect), ("size", size)) if v]
        if len(given) != 1:
            raise RuntimeError("box / aspect / size 三选一（现在给了 %d 种）" % len(given))
        if box:
            x, y, w, h = [int(v) for v in box]
            if w < 1 or h < 1:
                raise RuntimeError("box 的宽高要 >0")
            if x < 0 or y < 0 or x + w > im.width or y + h > im.height:
                raise RuntimeError("box 超出台面：图是 %d×%d" % (im.width, im.height))
            region = (x, y, x + w, y + h)
        else:
            if aspect:
                a = str(aspect).replace("：", ":")
                try:
                    aw, ah = [float(v) for v in a.split(":")]
                except ValueError as e:
                    raise RuntimeError("aspect 写法看不懂：%s（写 3:4 这样）" % aspect) from e
                if aw <= 0 or ah <= 0:
                    raise RuntimeError("aspect 两边都要 >0")
                target = aw / ah
                if im.width / im.height > target:
                    w = int(im.height * target)
                    h = im.height
                else:
                    w, h = im.width, int(im.width / target)
            else:
                w, h = [int(v) for v in size]
                if w < 1 or h < 1:
                    raise RuntimeError("size 的宽高要 >0")
                if w > im.width or h > im.height:
                    raise RuntimeError("要的尺寸比原图还大：图是 %d×%d" % (im.width, im.height))
            x = 0 if anchor == "start" else (im.width - w if anchor == "end" else (im.width - w) // 2)
            y = 0 if anchor == "start" else (im.height - h if anchor == "end" else (im.height - h) // 2)
            region = (x, y, x + w, y + h)
        target = pathlib.Path(str(out)) if out else src.parent / ("%s_crop%s" % (src.stem, src.suffix))
        q = out_path(_avoid_clobber(target, [path]), root)
        im.crop(region).save(str(q))
        return str(q)
    finally:
        im.close()


def image_trim(path, *, tolerance=8, out=None, root: str | None = None) -> str:
    """**去纯色边**：把四周与角落同色的那圈裁掉（扫描件的白边、截图的黑边）。

    ⚠️ 只做「纯色边」这一件事——**认主体/智能裁切是模型的事**，这里不做，界面上也不许这么写。
    `tolerance` 是色差容差（0-255）：扫描件的白边常带噪点，缺省 8 已经够宽松。"""
    from PIL import Image, ImageChops

    src, im = _load(path, root)
    try:
        tolr = int(tolerance)
        if not 0 <= tolr <= 255:
            raise RuntimeError("tolerance 要在 0..255（现在是 %s）" % tolerance)
        rgb = im.convert("RGB")
        corner = rgb.getpixel((0, 0))
        bg = Image.new("RGB", rgb.size, corner)
        diff = ImageChops.difference(rgb, bg).convert("L").point(lambda v: 255 if v > tolr else 0)
        box = diff.getbbox()
        if not box:
            raise RuntimeError("整张图都是同一个颜色（没有可裁的边）")
        target = pathlib.Path(str(out)) if out else src.parent / ("%s_trim%s" % (src.stem, src.suffix))
        q = out_path(_avoid_clobber(target, [path]), root)
        im.crop(box).save(str(q))
        return str(q)
    finally:
        im.close()


# ---------------------------------------------------------------------------
# 表格操作（P1c）：多工作簿/多 sheet 合并、按关键列匹配、按列或按行拆
#
# pandas（BSD-3）+ openpyxl（MIT），都已在包里。**不调模型、不重建数据**：读进来拼、原样写出去。
#
# ⚠️ 口径：这几支**只搬值**（表头行 + 数据行），不搬原表的样式（填充/边框/列宽）。
# 要「照原格式」那是 xlsx_to_pdf 那条路的事（服务端已有 LibreOffice 那条链）。
# 合并类会**丢公式**（读的是缓存值）——这与「按值合并」本来就是一件事，写进 note 里。
# ---------------------------------------------------------------------------

_EXCEL_MAX_ROWS = 1_048_576


def _safe_name(s: str, fallback: str = "sheet") -> str:
    """工作表名 / 文件名里不能有的字符换成下划线（Windows 的 `\\/:*?"<>|` 与空白）。"""
    out = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", str(s)).strip(" .")
    return (out or fallback)[:60]


def _read_table(path, sheet=None, root=None):
    """读一张表 → DataFrame（首行当表头）。**空表明确报错**，别写出一份空产物。

    xlsx/xlsm 走 openpyxl；csv / tsv / txt 走 pandas 的文本读法（工具箱那一族的
    「Excel→CSV」反过来也要能读 csv，不然导出链没法闭环）。"""
    import pandas as pd

    q = in_path(path, root)
    ext = q.suffix.lower().lstrip(".")
    if ext in ("csv", "tsv", "txt"):
        df = pd.read_csv(str(q), sep="\t" if ext in ("tsv", "txt") else ",")
    else:
        # ⚠️ **空串要当「没给」**：界面上的工作表文本框默认就是空串，直接透给 pandas 会报
        #    `Worksheet named '' not found`（真机走查踩过，四条导出全挂在这一句上）
        use = sheet if (sheet is not None and str(sheet).strip()) else 0
        df = pd.read_excel(str(q), sheet_name=use)
    if df.shape[1] == 0:
        raise RuntimeError("这张表一列都没有：%s" % path)
    return q, df


def _write_table(df, target: pathlib.Path, root=None, sheet_name=None) -> str:
    """写一份 xlsx（`index=False`：别把行号当一列写进去）。产物从不覆盖输入（调用方已让开）。"""
    q = out_path(target, root)
    kwargs = {}
    if sheet_name:
        kwargs["sheet_name"] = _safe_name(sheet_name)
    df.to_excel(str(q), index=False, **kwargs)
    return str(q)


def merge_workbook(paths, *, sheet=None, how="outer", out=None, root: str | None = None) -> str:
    """**多个工作簿合并成一个**（每份取同名 sheet 或第一张表），首行都是表头。

    `how="outer"`（缺省）= 列并集（缺的列补空）；`"inner"` = 只留各表都有的列。
    行数超 Excel 上限（1048576）自动开新 sheet。**合并按值来**：公式读的是缓存值。"""
    import pandas as pd

    if not paths:
        raise RuntimeError("至少要给一份 xlsx")
    frames = []
    for p in paths:
        _q, df = _read_table(p, sheet, root)
        frames.append(df)
    if how not in ("outer", "inner"):
        raise RuntimeError("how 只能是 outer 或 inner（现在是 %s）" % how)
    merged = pd.concat(frames, join=how, ignore_index=True) if len(frames) > 1 else frames[0]
    if merged.shape[1] > 16384:
        raise RuntimeError("合并后 %d 列，超过 Excel 的上限（16384）" % merged.shape[1])
    first = pathlib.Path(str(paths[0]))
    target = pathlib.Path(str(out)) if out else first.parent / ("%s_merged.xlsx" % first.stem)
    q = out_path(_avoid_clobber(target, paths), root)
    with pd.ExcelWriter(str(q), engine="openpyxl") as writer:
        if len(merged) <= _EXCEL_MAX_ROWS:
            merged.to_excel(writer, index=False, sheet_name="Sheet1")
        else:
            for i in range(0, len(merged), _EXCEL_MAX_ROWS):
                merged.iloc[i:i + _EXCEL_MAX_ROWS].to_excel(
                    writer, index=False, sheet_name="Sheet%d" % (i // _EXCEL_MAX_ROWS + 1))
    return str(q)


def merge_sheets(path, *, sheets=None, how="outer", out=None, root: str | None = None) -> str:
    """**同一份工作簿里的多张表合并成一张**。`sheets` 不给 = 全部（按工作簿里的顺序）。"""
    import pandas as pd

    q = in_path(path, root)
    xl = pd.ExcelFile(str(q))
    names = [s for s in (sheets or xl.sheet_names)]
    missing = [s for s in names if s not in xl.sheet_names]
    if missing:
        raise RuntimeError("这份工作簿里没有这些表：%s（它有：%s）" % ("、".join(missing), "、".join(xl.sheet_names)))
    if len(names) < 2:
        raise RuntimeError("要合并至少两张表（现在只有 %d 张）" % len(names))
    frames = []
    for s in names:
        frames.append(pd.read_excel(str(q), sheet_name=s))
    merged = pd.concat(frames, join=how if how in ("outer", "inner") else "outer", ignore_index=True)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_各表合并.xlsx" % q.stem)
    return _write_table(merged, _avoid_clobber(target, [path]), root, sheet_name="合并")


def merge_lookup(left, right, *, on=None, how="left", out=None, root: str | None = None) -> str:
    """**两表按关键列匹配合并**（VLOOKUP 那一类）。

    `on` 是关键列名（两边同名），也可以给 `[左列, 右列]` 两个不同的名字；不给就取两边同名的列。
    `how="left"`（缺省）= 左表每一行都留着（匹配不上就补空，与 VLOOKUP 的 NA 同义）；
    `"inner"` = 只留匹配上的。两边同名的非关键列会带 `_左`/`_右` 后缀。"""
    import pandas as pd

    _, ldf = _read_table(left, None, root)
    _, rdf = _read_table(right, None, root)
    keys = None
    if isinstance(on, (list, tuple)) and len(on) == 2:
        keys = (str(on[0]), str(on[1]))
    elif on:
        keys = (str(on), str(on))
    else:
        common = [c for c in ldf.columns if c in set(rdf.columns)]
        if not common:
            raise RuntimeError("两张表没有同名的列，得用 on= 指明按哪一列匹配")
        keys = (common[0], common[0])
    for side, key in (("左", keys[0]), ("右", keys[1])):
        if key not in (ldf.columns if side == "左" else rdf.columns):
            raise RuntimeError("%s表里没有「%s」这一列（它有：%s）"
                               % (side, key, "、".join(map(str, ldf.columns if side == "左" else rdf.columns))))
    if how not in ("left", "inner", "right", "outer"):
        raise RuntimeError("how 只能是 left / inner / right / outer（现在是 %s）" % how)
    merged = ldf.merge(rdf, left_on=keys[0], right_on=keys[1], how=how, suffixes=("_左", "_右"))
    lq = pathlib.Path(str(left))
    target = pathlib.Path(str(out)) if out else lq.parent / ("%s_匹配.xlsx" % lq.stem)
    return _write_table(merged, _avoid_clobber(target, [left, right]), root, sheet_name="匹配结果")


def split_sheet(path, *, by="column", column=None, every=None, sheets=False, out_dir=None,
                prefix=None, root: str | None = None) -> list:
    """**按列拆**或**按行拆**，两种选一种：

    - `by="column", column="部门"`：那一列的每个不同值各出一份（值是「空」的也出一份）
    - `by="rows", every=1000`：每 N 行一份

    `sheets=True` 时产物是**一份工作簿里多张 sheet**（表名就是那个值）；缺省是**多个工作簿**
    （文件名带那个值）。每份都带表头。"""
    import pandas as pd

    q, df = _read_table(path, None, root)
    chunks: list[tuple[str, "pd.DataFrame"]] = []
    if by == "rows":
        n = int(every or 0)
        if n < 1:
            raise RuntimeError("every 要 ≥1（现在是 %s）" % every)
        for i in range(0, len(df), n):
            chunks.append(("第%d-%d行" % (i + 1, min(i + n, len(df))), df.iloc[i:i + n]))
    elif by == "column":
        if not column:
            raise RuntimeError("按列拆要给 column=（按哪一列拆）")
        if column not in df.columns:
            raise RuntimeError("这份表里没有「%s」这一列（它有：%s）" % (column, "、".join(map(str, df.columns))))
        for value, part in df.groupby(column, dropna=False, sort=False):
            label = "空" if (value is None or (isinstance(value, float) and pd.isna(value))) else str(value)
            chunks.append((label, part))
    else:
        raise RuntimeError('by 只能是 "column" 或 "rows"（现在是 %s）' % by)
    if not chunks:
        raise RuntimeError("这份表里没有可拆的内容")
    _cap_outputs(len(chunks), "这次拆分")

    base = _default_dir(q, out_dir)
    stem = str(prefix) if prefix else q.stem
    if sheets:
        target = _avoid_clobber(base / ("%s_拆成多表.xlsx" % stem), [path])
        dst = out_path(target, root)
        with pd.ExcelWriter(str(dst), engine="openpyxl") as writer:
            for label, part in chunks:
                part.to_excel(writer, index=False, sheet_name=_safe_name(label, "空"))
        return [str(dst)]
    outs = []
    for label, part in chunks:
        target = _avoid_clobber(base / ("%s_%s.xlsx" % (stem, _safe_name(label, "空"))), [path])
        outs.append(_write_table(part, target, root, sheet_name=_safe_name(label, "空")))
    return outs


def office_to_pdf(path, *, out=None, root: str | None = None) -> str:
    """**Office 文件 → PDF**（docx / xlsx / pptx，以及旧格式 doc/xls/ppt），走随包 LibreOffice。

    转换矩阵由 kit 自己判（它认同族 + `→pdf` 那几格）。产物默认落在源文件旁边，**永不覆盖输入**。"""
    from office_service import lobridge as _lo

    q = in_path(path, root)
    if q.suffix.lower() == ".pdf":
        raise RuntimeError("这本来就是 PDF")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.pdf" % q.stem)
    dst = out_path(_avoid_existing(_avoid_clobber(target, [path])), root)
    _lo.convert(q, dst)
    return str(dst)


def office_to_images(path, *, fmt="png", dpi=150, out_dir=None, prefix=None, suffix=None,
                     root: str | None = None) -> list:
    """**Office 文件 → 逐页图片**：先过 LibreOffice 出 PDF，再用 PDFium 逐页栅格化。

    两跳是必须的——LibreOffice **不直接出多页图**（它只能导首页）。中间那份 PDF 落在临时目录、
    用完即删，不进用户的目录。

    ⚠️ 中间件不走 `pdf_to_images`：那份临时 PDF 在 root 之外，而 `pdf_to_images` 的生/产
    共用同一个 root——直接调会被自己的路径闸拦下。所以这里自己栅格化（同一套 PDFium + PIL）。"""
    from office_service import lobridge as _lo

    source = in_path(path, root)
    with Scratch("o2i") as sc:
        mid = source if source.suffix.lower() == ".pdf" else sc.file("mid.pdf")
        if mid is not source:
            _lo.convert(source, mid)
        ext, pil_fmt = img_fmt(fmt)
        doc = open_pdf(mid)                       # 临时件：不走用户那道路径闸
        try:
            total = len(doc.pages)
        finally:
            close(doc)
        base = _default_dir(source, out_dir)
        stem = str(prefix) if prefix else source.stem
        tail = str(suffix) if suffix else ""
        width = max(2, len(str(total)))
        raster = _pdfium().PdfDocument(str(mid))
        try:
            scale = int(dpi) / 72.0
            outs = []
            for pno in range(total):
                q = out_path(base / _name_for(stem, pno + 1, width, tail, ext), root)
                bitmap = raster[pno].render(scale=scale)
                try:
                    flatten(bitmap.to_pil()).save(str(q), pil_fmt)
                finally:
                    bitmap.close()
                outs.append(str(q))
            return outs
        finally:
            raster.close()


# ---------------------------------------------------------------------------
# Word 操作（P1d）：合并 / 按章节拆 / 按纸拆 / 邮件合并
#
# python-docx（MIT）。两条**边界**必须说在前面（界面上也要说）：
#   ① **样式表不合并**：拷贝的是正文 XML，源文件里那些产物没有的样式会丢（沿用产物自己的）。
#      这是 python-docx 这条路的边界——要保真得走 LibreOffice 或 COM，都不在本法里。
#   ② **图片关系要重挂**：`<a:blip r:embed="rId7">` 里那个 rId 指向**源文件的 rels**，
#      原样拷过来产物里就是坏图（打开报「无法显示此图片」）。`_remap_images` 专治这个。
# ---------------------------------------------------------------------------

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _remap_images(src_doc, dst_doc, elements) -> int:
    """把拷过来的元素里的图片关系重挂到目标文档，返回重挂了几张。"""
    from docx.oxml.ns import qn

    moved = 0
    for el in elements:
        for blip in el.iter(qn("a:blip")):
            rid = blip.get(qn("r:embed"))
            if not rid:
                continue
            part = src_doc.part.related_parts.get(rid)
            if part is None:
                continue
            new_rid, _img = dst_doc.part.get_or_add_image(io.BytesIO(part.blob))
            blip.set(qn("r:embed"), new_rid)
            moved += 1
    return moved


def _body_elements(doc):
    """正文元素（**去掉末尾那个 sectPr**——它是「本节页面设置」，跟着搬会把产物的页面设置带跑）。"""
    return [e for e in doc.element.body.iterchildren() if not e.tag.endswith("}sectPr")]


def _append_into(dst_doc, src_doc, *, page_break=False) -> int:
    """把源文档的正文追加到目标文档末尾（插在它自己的 sectPr 之前）。返回重挂的图片数。"""
    els = [deepcopy(e) for e in _body_elements(src_doc)]
    moved = _remap_images(src_doc, dst_doc, els)
    for el in els:
        dst_doc.element.body.insert(len(dst_doc.element.body) - 1, el)
    if page_break:
        dst_doc.add_page_break()          # 加在正文之后、sectPr 之前（上面那行插入的位置同理）
    return moved


def docx_merge(paths, *, out=None, page_break=True, root: str | None = None) -> str:
    """**多个 Word 合成一份**（顺着往下拼）。

    段落 / 表格 / **图片**按序搬（图片关系重挂，不然产物里图片是坏的）；**修订标记
    （`w:ins`/`w:del`）随 XML 一起带过来**（不合并、不裁决，原样搬）。`page_break=True` 时
    每份之间插一个分页——「两份合成一份」通常希望第二份另起一页。"""
    import docx

    if len(paths) < 2:
        raise RuntimeError("合并至少要给两份 Word（现在 %d 份）" % len(paths))
    for p in paths:
        in_path(p, root)
    base = docx.Document(str(paths[0]))
    for i, p in enumerate(paths[1:], start=1):
        _append_into(base, docx.Document(str(p)), page_break=page_break and i > 0)
    first = pathlib.Path(str(paths[0]))
    target = pathlib.Path(str(out)) if out else first.parent / ("%s_merged.docx" % first.stem)
    q = out_path(_avoid_clobber(target, paths), root)
    base.save(str(q))
    return str(q)


def _heading_level(paragraph) -> int | None:
    """这一段是不是标题、是第几级（`Heading 1`…`Heading 9`，按**样式名**判，与语言无关）。"""
    try:
        name = (paragraph.style.name or "")
    except Exception:  # noqa: BLE001  样式表里查不到就当他不是标题
        return None
    m = re.fullmatch(r"Heading\s*(\d+)", name.strip(), re.I)
    return int(m.group(1)) if m else None


def docx_split_by_heading(path, *, levels=(1,), out_dir=None, prefix=None,
                          root: str | None = None) -> list:
    """**按章节拆**：每个「标题 N」（N 在 `levels` 里）起一份新产物，直到下一个同级或更高级标题。

    正文里**没有任何命中标题**时明确报错——而不是产出一份和原件一模一样的文件（那看着像成功）。"""
    import docx
    from docx.text.paragraph import Paragraph

    src = in_path(path, root)
    doc = docx.Document(str(src))
    want = {int(x) for x in levels}
    body = list(doc.element.body.iterchildren())
    marks: list[tuple[int, str]] = []
    for i, el in enumerate(body):
        if el.tag != _W + "p":
            continue
        level = _heading_level(Paragraph(el, doc))
        if level is not None and level in want:
            marks.append((i, (Paragraph(el, doc).text or "").strip() or ("标题%d" % level)))
    if not marks:
        raise RuntimeError("这份文档里没有第 %s 级标题，拆不出章节" % "、".join(str(x) for x in sorted(want)))
    marks.append((len(body), ""))                       # 收尾哨兵
    base = _default_dir(src, out_dir)
    stem = str(prefix) if prefix else src.stem
    width = max(2, len(str(len(marks) - 1)))
    outs = []
    for k in range(len(marks) - 1):
        start, title = marks[k]
        part = docx.Document()                          # 新产物：用默认模板（见本节开头的边界①）
        els = [deepcopy(el) for el in body[start:marks[k + 1][0]]]
        _remap_images(doc, part, els)
        for el in els:
            part.element.body.insert(len(part.element.body) - 1, el)
        target = _avoid_clobber(base / ("%s_%s_%s.docx" % (stem, "%0*d" % (width, k + 1), _safe_name(title, "章节"))), [path])
        q = out_path(target, root)
        part.save(str(q))
        outs.append(str(q))
    return outs


def docx_split_by_page(path, *, out_dir=None, prefix=None, suffix=None,
                       root: str | None = None) -> list:
    """**按纸拆分**（每页一份）。

    ⚠️ 两条代价要写在界面上：
      ① **产物是 PDF 不是 docx**——Word 文件里不存页边界，只有真 Word（COM）能一边算页一边
         仍写 docx，而本法**不走 COM**；
      ② 分页是 **LibreOffice 的分页**，与用 Word 打开时偶尔差一页。"""
    from office_service import lobridge as _lo

    src = in_path(path, root)
    with Scratch("d2p") as sc:
        mid = sc.file("mid.pdf")
        _lo.convert(src, mid)
        doc = open_pdf(mid)                             # 临时件：不走用户那道路径闸
        try:
            total = len(doc.pages)
            _cap_outputs(total, "这次拆分")
            base = _default_dir(src, out_dir)
            stem = str(prefix) if prefix else src.stem
            tail = str(suffix) if suffix else ""
            width = max(2, len(str(total)))
            outs = []
            for i in range(total):
                new = _pikepdf().new()
                new.pages.append(doc.pages[i])
                outs.append(save_pdf(new, base / _name_for(stem, i + 1, width, tail, "pdf"), root))
            return outs
        finally:
            close(doc)


def _each_paragraph(doc):
    """正文里**所有**段落，含表格单元格里的（邮件合并的模板常把字段放在表格里）。"""
    for p in doc.paragraphs:
        yield p
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    yield p
                for t in cell.tables:
                    for r2 in t.rows:
                        for c2 in r2.cells:
                            for p2 in c2.paragraphs:
                                yield p2


def _fill_paragraph(paragraph, mapping: dict) -> int:
    """把这一段里的 `{{字段}}` 换掉，返回换了几处。

    先试**逐 run 替换**（保住这段的局部格式——某个词加粗那种）；一个占位符被 Word 拆到
    多个 run 里时，退化成「把整段文字合起来替换、结果写回第一个 run」——那一段的局部格式会丢
    （模板里占位符本来就是纯文本，通常无伤大雅，但要留个话）。"""
    text = paragraph.text or ""
    if "{{" not in text:
        return 0
    n = 0
    for run in paragraph.runs:
        if "{{" in (run.text or ""):
            new = run.text
            for k, v in mapping.items():
                token = "{{%s}}" % k
                if token in new:
                    n += new.count(token)
                    new = new.replace(token, str(v))
            run.text = new
    if "{{" not in (paragraph.text or ""):
        return n
    merged = paragraph.text
    for k, v in mapping.items():
        token = "{{%s}}" % k
        if token in merged:
            n += merged.count(token)
            merged = merged.replace(token, str(v))
    if paragraph.runs:
        paragraph.runs[0].text = merged
        for run in paragraph.runs[1:]:
            run.text = ""
    return n


def docx_mailmerge(template, rows, *, out_dir=None, prefix=None, root: str | None = None) -> list:
    """**邮件合并**：模板里的 `{{字段}}` 逐行替换，**一行产出一份文档**。

    `rows` 是 `[{"姓名": "张三", "部门": "销售"}, …]`。产物名取第一列的值（没有就用序号）。
    模板每份都**重新打开一次**（不是在上一份的产物上改），所以每份都干净。"""
    import docx

    if not rows:
        raise RuntimeError("至少要给一行数据")
    q = in_path(template, root)
    base = _default_dir(q, out_dir)
    stem = str(prefix) if prefix else q.stem
    width = max(2, len(str(len(rows))))
    outs, missed = [], 0
    for i, row in enumerate(rows, start=1):
        if not isinstance(row, dict):
            raise RuntimeError("rows 的每一项都要是「字段→值」的字典")
        doc = docx.Document(str(q))
        filled = sum(_fill_paragraph(p, row) for p in _each_paragraph(doc))
        if filled == 0:
            missed += 1
        label = ""
        for v in row.values():
            if v not in (None, ""):
                label = _safe_name(str(v), "第%d份" % i)
                break
        target = _avoid_clobber(base / ("%s_%s_%s.docx" % (stem, "%0*d" % (width, i), label or ("第%d份" % i))), [template])
        dst = out_path(target, root)
        doc.save(str(dst))
        outs.append(str(dst))
    if missed:
        raise RuntimeError("有 %d 份一条占位符都没替换上——这份模板里可能没有 `{{字段}}`（检查一下写法）" % missed)
    return outs


# ---------------------------------------------------------------------------
# PPT 操作（P1d）：合并 / 拆分
#
# python-pptx（MIT）。坑与 Word 那边同源但更麻烦：**每一页有自己的 rels**——
# `<a:blip r:embed="rId3">` 里那个 rId 指向**源文件那一页的 rels**，原样拷过来图片全坏。
# 另外版式（layout）是**逐演示**的：跨文件拷页只能借目标那边的版式（同名优先）。
# ---------------------------------------------------------------------------

_P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"


def _remap_slide_rels(src_slide, dst_slide, elements) -> int:
    """把拷过来的图形元素上的关系重挂到目标页，返回**跳过的音视频数**。

    图片：按字节重新加进目标页；外链：照原样重新建一条 external 关系；
    **音视频不搬**（要连媒体部件与播放设置一起搬，这一版不做）——那种关系的属性会被**摘掉**，
    免得产物里留一个指向不存在关系的坏引用（打开时弹「无法播放媒体」）。"""
    from pptx.opc.constants import RELATIONSHIP_TYPE as RT
    from pptx.oxml.ns import qn

    skipped = 0
    for el in elements:
        for node in el.iter():
            for attr in (qn("r:embed"), qn("r:link"), qn("r:id")):
                rid = node.get(attr)
                if not rid:
                    continue
                rel = src_slide.part.rels.get(rid)
                if rel is None:
                    node.attrib.pop(attr, None)
                    continue
                if rel.is_external:
                    node.set(attr, dst_slide.part.relate_to(rel.target_ref, rel.reltype, is_external=True))
                elif rel.reltype == RT.IMAGE:
                    _part, new_rid = dst_slide.part.get_or_add_image_part(io.BytesIO(rel.target_part.blob))
                    node.set(attr, new_rid)
                else:
                    node.attrib.pop(attr, None)          # 音视频等：不搬，也不留坏引用
                    skipped += 1
    return skipped


def _pick_layout(dst_prs, src_slide):
    """目标演示里挑一张与源页**同名**的版式；没有就用第一张。

    为什么按名字：版式（占位符位置、母版配色字体）是**逐演示**的，跨文件拷页只能借目标
    这边的版式——名字对上了观感最接近，对不上就退化成「用目标的第一张版式」。"""
    name = None
    try:
        name = src_slide.slide_layout.name
    except Exception:  # noqa: BLE001
        name = None
    if name:
        for layout in dst_prs.slide_layouts:
            if layout.name == name:
                return layout
    return dst_prs.slide_layouts[0]


def _copy_slide(src_slide, dst_prs) -> int:
    """把源演示的一页拷进目标演示，返回跳过的音视频数。

    做法：在目标里按版式**新建一页**，再把源页的图形树（`spTree` 的子元素，去掉那两个必需的
    `nvGrpSpPr`/`grpSpPr`）深拷进去、逐条重挂关系。"""
    new = dst_prs.slides.add_slide(_pick_layout(dst_prs, src_slide))
    src_tree = src_slide.shapes._spTree
    keep = [e for e in src_tree.iterchildren() if e.tag not in (_P + "nvGrpSpPr", _P + "grpSpPr")]
    els = [deepcopy(e) for e in keep]
    skipped = _remap_slide_rels(src_slide, new, els)
    for el in els:
        new.shapes._spTree.append(el)
    return skipped


def pptx_merge(paths, *, out=None, root: str | None = None) -> str:
    """**多份 PPT 合成一份**（页序 = 文件顺序，文件内保持原序）。

    ⚠️ 三条边界：
      ① **版面（页宽高）按第一份**——后面那些页若尺寸不同，会按原坐标摆，可能溢出边框；
      ② **版式借目标这边的**（同名优先，否则用第一张），所以母版配色/字体跟随第一份；
      ③ **音视频不搬**（图片会重挂）——产物里那些位置会空着，不是坏引用。"""
    from pptx import Presentation

    if len(paths) < 2:
        raise RuntimeError("合并至少要给两份 PPT（现在 %d 份）" % len(paths))
    for p in paths:
        in_path(p, root)
    dst = Presentation(str(paths[0]))
    for p in paths[1:]:
        src = Presentation(str(p))
        for slide in src.slides:
            _copy_slide(slide, dst)
    first = pathlib.Path(str(paths[0]))
    target = pathlib.Path(str(out)) if out else first.parent / ("%s_merged.pptx" % first.stem)
    q = out_path(_avoid_clobber(target, paths), root)
    dst.save(str(q))
    return str(q)


def pptx_split(path, *, pages=None, every=None, parts=None, out_dir=None, prefix=None,
               suffix=None, root: str | None = None) -> list:
    """把一份 PPT 拆成多份。三种给法选一种，**都不给 = 每页一份**：

    - `pages="1,3-5"`：抽出来合成**一份**（页序照写法来）
    - `every=N`：每 N 页一份
    - `parts=[1,2,3]`：各份的页数（合计必须等于总页数）

    产物页宽高与源一致（新演示默认是 4:3，不设就跟源不一样）。"""
    from pptx import Presentation

    src_p = in_path(path, root)
    src = Presentation(str(src_p))
    total = len(src.slides)
    if total == 0:
        raise RuntimeError("这份 PPT 一页都没有")
    if pages is not None:
        groups = [parse_pages(pages, total, "pages")]
    elif every is not None:
        n = int(every)
        if n < 1:
            raise RuntimeError("every 要 ≥1（现在是 %s）" % every)
        groups = [list(range(i, min(i + n, total))) for i in range(0, total, n)]
    elif parts is not None:
        sizes = [int(x) for x in parts]
        if any(s < 1 for s in sizes):
            raise RuntimeError("parts 里每一项都要 ≥1：%s" % parts)
        if sum(sizes) != total:
            raise RuntimeError("parts 合计 %d 页，与这份 PPT 的 %d 页对不上" % (sum(sizes), total))
        groups, at = [], 0
        for s in sizes:
            groups.append(list(range(at, at + s)))
            at += s
    else:
        groups = [[i] for i in range(total)]
    _cap_outputs(len(groups), "这次拆分")

    base = _default_dir(src_p, out_dir)
    stem = str(prefix) if prefix else src_p.stem
    tail = str(suffix) if suffix else ""
    width = max(2, len(str(len(groups))))
    outs = []
    for i, g in enumerate(groups, start=1):
        new = Presentation()
        new.slide_width, new.slide_height = src.slide_width, src.slide_height
        while len(new.slides):                                  # 默认模板自带一页空白，清掉
            _drop_slide(new, new.slides[0])
        for idx in g:
            _copy_slide(src.slides[idx], new)
        q = out_path(base / _name_for(stem, i, width, tail, "pptx"), root)
        new.save(str(q))
        outs.append(str(q))
    return outs


def _drop_slide(prs, slide) -> None:
    """删掉一页。python-pptx 没有这个 API：要从 `sldIdLst` 里摘掉那条 sldId **并断开关系**
    （只摘不拆的话，产物里会留一条指向不存在页的关系）。"""
    sld_ids = prs.slides._sldIdLst
    for sld in list(sld_ids):
        if prs.part.related_part(sld.rId) is slide.part:
            prs.part.drop_rel(sld.rId)
            sld_ids.remove(sld)
            return


_BULLETS_PER_SLIDE = 12      # 一页最多几条要点（再多就另起一页）
_TABLE_ROWS_PER_SLIDE = 20   # 表格页最多几行（多的给一页带「还有 N 行」的提示）
_TABLE_COLS_MAX = 8          # 表格页最多几列


def pptx_from_outline(source, *, out=None, title=None, root: str | None = None) -> str:
    """**把大纲排成 PPT**（朴素版）：Word / Excel / Markdown·txt 各按自己那套读成大綱。

    - `.docx`：「标题 N」起一张新页、后面的普通段落当要点；表格各自成一页
    - `.xlsx`：每张工作表一页（表格形式，行列有上限，超了会写一句「还有 N 行」）
    - `.md` / `.txt`：`#` / `##` 起页，`-` `*` `1.` 开头当要点

    ⚠️ **这是「排」不是「设计」**：版式用模板自带的「标题+内容」，不挑配色、不放图、不写文案——
    要好看的版式还是得有人（或 AI）来做。产物是给人改的起点，不是成品。"""
    import docx as _docx
    from pptx import Presentation
    from pptx.util import Pt

    src = in_path(source, root)
    ext = src.suffix.lstrip(".").lower()
    sections: list[tuple[str, list[str], list[list[str]]]] = []   # (标题, 要点, 表格)

    def push(title_text, bullets=None, tables=None):
        sections.append((title_text or "", list(bullets or []), list(tables or [])))

    if ext == "docx":
        doc = _docx.Document(str(src))
        cur_title, cur_bullets, cur_tables = None, [], []
        from docx.text.paragraph import Paragraph

        for el in doc.element.body.iterchildren():
            if el.tag == _W + "p":
                p = Paragraph(el, doc)
                text = (p.text or "").strip()
                if not text:
                    continue
                lvl = _heading_level(p)
                if lvl is not None:
                    if cur_title is not None or cur_bullets or cur_tables:
                        push(cur_title, cur_bullets, cur_tables)
                    cur_title, cur_bullets, cur_tables = text, [], []
                else:
                    cur_bullets.append(text)
            elif el.tag == _W + "tbl":
                tbl = next((t for t in doc.tables if t._tbl is el), None)
                if tbl is not None:
                    cur_tables.append([[c.text.strip() for c in row.cells] for row in tbl.rows])
        push(cur_title, cur_bullets, cur_tables)
    elif ext in ("xlsx", "xlsm"):
        import pandas as pd

        book = pd.read_excel(str(src), sheet_name=None)
        for name, df in book.items():
            rows = [[str(c) for c in df.columns]] + [[("" if v is None else str(v)) for v in r]
                                                    for r in df.itertuples(index=False)]
            push(str(name), [], [rows])
    elif ext in ("md", "markdown", "txt"):
        cur_title, cur_bullets = None, []
        for raw in src.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw.rstrip()
            if not line.strip():
                continue
            if line.lstrip().startswith("#"):
                if cur_title is not None or cur_bullets:
                    push(cur_title, cur_bullets)
                cur_title, cur_bullets = line.lstrip("#").strip(), []
            else:
                cur_bullets.append(re.sub(r"^\s*(?:[-*•]|\d+[.)])\s*", "", line).strip())
        push(cur_title, cur_bullets)
    else:
        raise RuntimeError("看得出大纲的只有 docx / xlsx / md / txt（现在是 .%s）" % ext)

    sections = [s for s in sections if s[0] or s[1] or s[2]]
    if not sections:
        raise RuntimeError("这份文件里没读出任何可排的内容（标题、段落、表格都没有）")

    prs = Presentation()
    layout = prs.slide_layouts[1] if len(prs.slide_layouts) > 1 else prs.slide_layouts[0]
    if title:
        cover = prs.slides.add_slide(prs.slide_layouts[0])
        cover.shapes.title.text = str(title)
    for head, bullets, tables in sections:
        chunks = [bullets[i:i + _BULLETS_PER_SLIDE] for i in range(0, len(bullets), _BULLETS_PER_SLIDE)] or [[]]
        for k, chunk in enumerate(chunks):
            slide = prs.slides.add_slide(layout)
            slide.shapes.title.text = head if k == 0 else "%s（续）" % head
            body = slide.placeholders[1].text_frame
            body.clear()
            for i, line in enumerate(chunk):
                para = body.paragraphs[0] if i == 0 else body.add_paragraph()
                para.text = line
                para.font.size = Pt(18)
        for table in tables:
            rows = table[:_TABLE_ROWS_PER_SLIDE]
            cols = max((len(r) for r in rows), default=0)
            if cols == 0:
                continue
            cols = min(cols, _TABLE_COLS_MAX)
            slide = prs.slides.add_slide(layout)
            slide.shapes.title.text = head
            # add_table 要 left/top/width/height（EMU），照页面自己摆
            from pptx.util import Inches

            grid = slide.shapes.add_table(len(rows), cols, Inches(0.5), Inches(1.5), Inches(9), Inches(0.4 * len(rows)))
            t = grid.table
            for r, row in enumerate(rows):
                for c in range(cols):
                    cell = t.cell(r, c)
                    cell.text = row[c] if c < len(row) else ""
                    for para in cell.text_frame.paragraphs:
                        for run in para.runs:
                            run.font.size = Pt(12)
            if len(table) > _TABLE_ROWS_PER_SLIDE:
                box = slide.shapes.add_textbox(Inches(0.5), Inches(0.4 * len(rows) + 1.7), Inches(9), Inches(0.4))
                box.text_frame.text = "……还有 %d 行（这一页只放前 %d 行）" % (len(table) - _TABLE_ROWS_PER_SLIDE, _TABLE_ROWS_PER_SLIDE)

    target = pathlib.Path(str(out)) if out else src.parent / ("%s.pptx" % src.stem)
    q = out_path(_avoid_clobber(target, [source]), root)
    prs.save(str(q))
    return str(q)


# ---------------------------------------------------------------------------
# 侧车那一层要的：命令 → 函数
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# 表格 ↔ 文本 / 代码（导出与导入）
#
# 这一族全是「把一张表换个皮」：读进 DataFrame → 按格式拼字符串 → 落一个文本文件。
# 各支的差别只在**拼法**，所以实现是一张 `_EMITTERS` 表 + 一个入口；`OPS` 里每支工具
# 用 `_export_op(fmt)` 绑一个格式过去——**加一种格式 = 加一个函数 + 一行**。
#
# ⚠️ 绑定出来的 op 签名一律取「这一族所有卡片可能发的键的并集」（sheet/mode/table/
#    root_tag/row_tag/out/root）。UI 那边按卡片把 opts 全发下来，签名窄一格就会
#    报 unexpected keyword——这正是上一轮 `merge_lookup` 栽的那个坑。
# ---------------------------------------------------------------------------

def table_export(path, *, format="csv", sheet=None, mode=None, table=None, types=None,
                 batch=None, root_tag=None, row_tag=None, sheet_name=None,
                 out=None, root: str | None = None) -> str:
    """一张表 → 文本/代码文件。格式见 `_EMITTERS`。产物落在源文件旁边。"""
    q, df = _read_table(path, sheet, root)
    emitter = _EMITTERS.get(format)
    if emitter is None:
        raise RuntimeError("不认识的导出格式：%s（有：%s）" % (format, "、".join(sorted(_EMITTERS))))
    text, suffix = emitter(df, dict(mode=mode, table=table, types=types, batch=batch,
                                    root_tag=root_tag, row_tag=row_tag,
                                    sheet_name=sheet_name, stem=q.stem))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s%s" % (q.stem, suffix))
    dst = out_path(_avoid_clobber(target, [path]), root)
    # csv/tsv 带 BOM：不然 Excel 打开中文是乱码（这一族最常见的去处就是「拖回 Excel」）
    dst.write_text(text, encoding="utf-8-sig" if suffix in (".csv", ".tsv") else "utf-8", newline="")
    return str(dst)


def table_import(path, *, format="csv", delimiter=None, sheet_name=None,
                 out=None, root: str | None = None) -> str:
    """文本/代码文件 → 一份 xlsx。`format`：csv / tsv / json / text（按分隔符切列）/ textlist（一行一条）。"""
    q = in_path(path, root)
    raw = q.read_text(encoding="utf-8-sig", errors="replace")
    import pandas as pd

    if format == "json":
        data = json.loads(raw or "[]")
        if isinstance(data, dict):
            # {"列": [值…]} 与 [{"列": 值}…] 两种都收
            df = pd.DataFrame(data) if all(isinstance(v, list) for v in data.values()) else pd.DataFrame([data])
        elif isinstance(data, list) and data and isinstance(data[0], dict):
            df = pd.DataFrame(data)
        elif isinstance(data, list) and data and isinstance(data[0], list):
            df = pd.DataFrame(data)
        else:
            raise RuntimeError("这段 JSON 不是「数组」也不是「对象」：解不出表")
    elif format in ("csv", "tsv"):
        sep = "\t" if format == "tsv" else ","
        df = pd.read_csv(io.StringIO(raw), sep=sep)
    elif format == "text":
        sep = delimiter if delimiter else "\t"
        rows = [ln.split(sep) for ln in raw.splitlines() if ln.strip()]
        if not rows:
            raise RuntimeError("这份文本一行内容都没有")
        width = max(len(r) for r in rows)
        rows = [r + [""] * (width - len(r)) for r in rows]
        df = pd.DataFrame(rows[1:], columns=rows[0])
    elif format == "textlist":
        lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
        if not lines:
            raise RuntimeError("这份文本一行内容都没有")
        df = pd.DataFrame({sheet_name or "内容": lines})
    else:
        raise RuntimeError("不认识的导入格式：%s" % format)
    if df.shape[1] == 0:
        raise RuntimeError("解出来一列都没有：%s" % path)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.xlsx" % q.stem)
    return _write_table(df, _avoid_clobber(target, [path]), root, sheet_name=sheet_name or q.stem)


def table_column_to_text(path, *, column=None, sheet=None, sheet_out=None,
                         out=None, root: str | None = None) -> str:
    """取**某一列**导出成一行一条的文本（列名按表头给；不给就取第一列）。"""
    q, df = _read_table(path, sheet, root)
    col = column or str(df.columns[0])
    if col not in [str(c) for c in df.columns]:
        raise RuntimeError("这份表里没有「%s」这一列（它有：%s）"
                           % (col, "、".join(str(c) for c in df.columns)))
    real = next(c for c in df.columns if str(c) == col)
    lines = ["" if _is_blank(v) else _plain(v) for v in df[real].tolist()]
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%s.txt" % (q.stem, _safe_name(col, "列")))
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return str(dst)


# ---- 小工具 ---------------------------------------------------------------

def _is_blank(v) -> bool:
    if v is None:
        return True
    try:
        return bool(v != v)          # NaN
    except Exception:
        return False


def _plain(v) -> str:
    """单元格 → 文本（整数别写成 `1.0`，这是这一族最常见的观感问题）。"""
    if _is_blank(v):
        return ""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if hasattr(v, "isoformat") and not isinstance(v, str):
        try:
            return v.isoformat(sep=" ") if hasattr(v, "hour") else v.isoformat()
        except Exception:
            return str(v)
    return str(v)


def _scalar(v):
    """单元格 → JSON/YAML 能序列化的值（NaN → None，numpy 标量 → python 标量）。"""
    if _is_blank(v):
        return None
    if isinstance(v, (bool, int, float, str)):
        return v
    if hasattr(v, "item"):
        try:
            return v.item()
        except Exception:
            pass
    return _plain(v)


def _records(df) -> list:
    return [{str(c): _scalar(v) for c, v in row.items()} for row in df.to_dict(orient="records")]


def _rows(df) -> list:
    return [[_plain(v) for v in row] for row in df.itertuples(index=False, name=None)]


def _pick_col(df, *names):
    """按表头认列（不认大小写与空白）。认不出来返回 None——**不猜**。"""
    want = {n.lower() for n in names}
    for c in df.columns:
        if str(c).strip().lower() in want:
            return c
    return None


def _tag(s: str, fallback: str = "col") -> str:
    t = re.sub(r"[^0-9A-Za-z_\u4e00-\u9fff]+", "_", str(s)).strip("_")
    if not t or re.match(r"^[0-9]", t):
        t = fallback + "_" + t
    return t


def _yaml_scalar(v) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    # 统一走 JSON 的双引号字符串——它在 YAML 里就是合法的流标量，省掉一堆转义边角
    return json.dumps(str(v), ensure_ascii=False)


def _lit_scalar(v, *, python: bool) -> str:
    if v is None:
        return "None" if python else "null"
    if isinstance(v, bool):
        return ("True" if v else "False") if python else ("true" if v else "false")
    if isinstance(v, (int, float)):
        return str(v)
    return json.dumps(str(v), ensure_ascii=False)


# ---- 各种拼法 -------------------------------------------------------------

def _em_csv(df, o):
    return df.to_csv(index=False), ".csv"


def _em_tsv(df, o):
    return df.to_csv(index=False, sep="\t"), ".tsv"


def _em_json(df, o):
    recs = _records(df)
    if (o.get("mode") or "array") == "object":
        first = str(df.columns[0])
        obj = {}
        for r in recs:
            key = r.pop(first, None)
            obj[str(key)] = r
        return json.dumps(obj, ensure_ascii=False, indent=2, default=str), ".json"
    return json.dumps(recs, ensure_ascii=False, indent=2, default=str), ".json"


def _em_jsonl(df, o):
    return "".join(json.dumps(r, ensure_ascii=False, default=str) + "\n" for r in _records(df)), ".jsonl"


def _em_html(df, o):
    import html as _h

    head = "".join("<th>%s</th>" % _h.escape(str(c)) for c in df.columns)
    body = "".join("<tr>%s</tr>" % "".join("<td>%s</td>" % _h.escape(c) for c in row) for row in _rows(df))
    doc = ("<!doctype html>\n<html lang=\"zh\">\n<head>\n<meta charset=\"utf-8\">\n"
           "<title>%s</title>\n<style>table{border-collapse:collapse}"
           "th,td{border:1px solid #d9d9d9;padding:4px 8px;font-size:13px}"
           "th{background:#fafafa;text-align:left}</style>\n</head>\n<body>\n"
           "<table>\n<thead><tr>%s</tr></thead>\n<tbody>%s</tbody>\n</table>\n</body>\n</html>\n"
           % (_h.escape(o.get("stem") or "表格"), head, body))
    return doc, ".html"


def _em_text(df, o):
    # ⚠️ **要带表头**：与 csv/tsv/markdown/html 那几个出口保持一致。
    # 只出数据行的话，用户拿到的文本没法跟别的出口对上，也看不出哪列是哪列。
    lines = ["\t".join(str(c) for c in df.columns)]
    lines += ["\t".join(row) for row in _rows(df)]
    return "".join(ln + "\n" for ln in lines), ".txt"


def _em_md(df, o):
    cols = [str(c) for c in df.columns]
    out = ["| " + " | ".join(c.replace("|", "\\|") for c in cols) + " |",
           "| " + " | ".join("---" for _ in cols) + " |"]
    for row in _rows(df):
        out.append("| " + " | ".join(v.replace("|", "\\|").replace("\n", " ") for v in row) + " |")
    return "\n".join(out) + "\n", ".md"


def _sql_type(series) -> str:
    import pandas as pd

    if pd.api.types.is_bool_dtype(series):
        return "INTEGER"
    if pd.api.types.is_integer_dtype(series):
        return "INTEGER"
    if pd.api.types.is_float_dtype(series):
        return "REAL"
    return "TEXT"


def _sql_lit(v) -> str:
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def _em_sql(df, o):
    name = _safe_name(o.get("table") or o.get("sheet_name") or o.get("stem") or "sheet", "sheet")
    cols = [str(c) for c in df.columns]
    # 类型默认按 dtype 推，`types` 给了就按列序覆盖（「高级转 SQL」那张卡用它）
    override = [x.strip().upper() for x in str(o.get("types") or "").split(",") if x.strip()]
    types = override if len(override) == len(cols) else [_sql_type(df[c]) for c in cols]
    if override and len(override) != len(cols):
        raise RuntimeError("types 给了 %d 个，这份表有 %d 列——要么给全，要么别给"
                           % (len(override), len(cols)))
    ddl = "CREATE TABLE %s (\n%s\n);\n" % (
        name, ",\n".join('  "%s" %s' % (c.replace('"', '""'), t) for c, t in zip(cols, types)))
    collist = ", ".join('"%s"' % c.replace('"', '""') for c in cols)
    batch = int(o.get("batch") or 0)
    lines = [ddl]
    recs = _records(df)
    if batch > 0:
        # 一条 INSERT 装多行（大表用；行数上限由调用方给）
        for i in range(0, len(recs), batch):
            chunk = recs[i:i + batch]
            values = ",\n  ".join("(" + ", ".join(_sql_lit(r[c]) for c in cols) + ")" for r in chunk)
            lines.append("INSERT INTO %s (%s) VALUES\n  %s;\n" % (name, collist, values))
    else:
        for r in recs:
            lines.append("INSERT INTO %s (%s) VALUES (%s);\n"
                         % (name, collist, ", ".join(_sql_lit(r[c]) for c in cols)))
    return "".join(lines), ".sql"


def _em_xml(df, o):
    import xml.sax.saxutils as _x

    root_tag = _tag(o.get("root_tag") or "rows", "root")
    row_tag = _tag(o.get("row_tag") or "row", "row")
    cols = [str(c) for c in df.columns]
    out = ['<?xml version="1.0" encoding="UTF-8"?>\n<%s>\n' % root_tag]
    for r in _records(df):
        out.append("  <%s>" % row_tag)
        for c in cols:
            v = r[c]
            out.append("<%s>%s</%s>" % (_tag(c), "" if v is None else _x.escape(str(v)), _tag(c)))
        out.append("</%s>\n" % row_tag)
    out.append("</%s>\n" % root_tag)
    return "".join(out), ".xml"


def _em_yaml(df, o):
    out = []
    for r in _records(df):
        out.append("- " + "\n  ".join("%s: %s" % (_tag(k), _yaml_scalar(v)) for k, v in r.items()))
    return "\n".join(out) + "\n", ".yaml"


def _em_php(df, o):
    lines = ["<?php\n", "return [\n"]
    for r in _records(df):
        lines.append("    [" + ", ".join("%s => %s" % (json.dumps(k, ensure_ascii=False), _php_lit(v))
                                         for k, v in r.items()) + "],\n")
    lines.append("];\n")
    return "".join(lines), ".php"


def _php_lit(v) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    return json.dumps(str(v), ensure_ascii=False)


def _em_js(df, o):
    return "const rows = " + json.dumps(_records(df), ensure_ascii=False, indent=2, default=str) + ";\n", ".js"


def _em_python(df, o):
    body = ",\n".join("    {" + ", ".join("%s: %s" % (json.dumps(k, ensure_ascii=False), _lit_scalar(v, python=True))
                                          for k, v in r.items()) + "}" for r in _records(df))
    return "rows = [\n%s,\n]\n" % body if body else "rows = []\n", ".py"


def _em_vcf(df, o):
    fn = _pick_col(df, "姓名", "名字", "name", "fn", "名称")
    tel = _pick_col(df, "电话", "手机", "手机号", "tel", "phone")
    mail = _pick_col(df, "邮箱", "email", "mail", "e-mail")
    org = _pick_col(df, "公司", "单位", "org", "organization")
    if fn is None and tel is None and mail is None:
        raise RuntimeError("认不出姓名/电话/邮箱列——VCF 至少要有一列（表头写成「姓名」「电话」「邮箱」即可）")
    out = []
    for r in _records(df):
        out.append("BEGIN:VCARD\nVERSION:3.0\n")
        out.append("FN:%s\n" % (r.get(str(fn)) or ""))
        if fn is not None and r.get(str(fn)):
            out.append("N:%s;;;;\n" % r[str(fn)])
        if tel is not None and r.get(str(tel)):
            out.append("TEL;TYPE=CELL:%s\n" % _plain(r[str(tel)]))
        if mail is not None and r.get(str(mail)):
            out.append("EMAIL;TYPE=INTERNET:%s\n" % r[str(mail)])
        if org is not None and r.get(str(org)):
            out.append("ORG:%s\n" % r[str(org)])
        out.append("END:VCARD\n")
    return "".join(out), ".vcf"


def _em_ics(df, o):
    import datetime as _dt

    title = _pick_col(df, "标题", "主题", "摘要", "title", "summary", "事件")
    start = _pick_col(df, "开始", "开始时间", "start", "开始日期")
    end = _pick_col(df, "结束", "结束时间", "end", "结束日期")
    where = _pick_col(df, "地点", "location", "地址")
    desc = _pick_col(df, "描述", "备注", "description", "note")
    if title is None or start is None:
        raise RuntimeError("认不出标题/开始时间列——ICS 至少要这两列（表头写成「标题」「开始」即可）")

    def stamp(v):
        if _is_blank(v):
            return None
        if hasattr(v, "strftime"):
            return v.strftime("%Y%m%dT%H%M%S") if getattr(v, "hour", 0) or getattr(v, "minute", 0) \
                else v.strftime("%Y%m%d")
        s = re.sub(r"[^0-9]", "", str(v))
        return s[:8] if len(s) >= 8 else None

    out = ["BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//GongWeiDaZi//Tools//CN\nCALSCALE:GREGORIAN\n"]
    for r in _records(df):
        s = stamp(r.get(str(start)))
        if not s:
            continue
        e = stamp(r.get(str(end))) if end is not None else None
        out.append("BEGIN:VEVENT\n")
        out.append("UID:%s@gongweidazi\n" % _dt.datetime.now().strftime("%Y%m%d%H%M%S%f"))
        out.append("DTSTART:%s\n" % s)
        if e:
            out.append("DTEND:%s\n" % e)
        out.append("SUMMARY:%s\n" % (r.get(str(title)) or ""))
        if where is not None and r.get(str(where)):
            out.append("LOCATION:%s\n" % r[str(where)])
        if desc is not None and r.get(str(desc)):
            out.append("DESCRIPTION:%s\n" % str(r[str(desc)]).replace("\n", "\\n"))
        out.append("END:VEVENT\n")
    out.append("END:VCALENDAR\n")
    return "".join(out), ".ics"


def _em_geojson(df, o):
    lat = _pick_col(df, "纬度", "lat", "latitude", "y")
    lon = _pick_col(df, "经度", "lng", "lon", "longitude", "x")
    if lat is None or lon is None:
        raise RuntimeError("认不出经度/纬度列——GeoJSON 要这两列（表头写成「经度」「纬度」即可）")
    feats = []
    skipped = 0
    for r in _records(df):
        try:
            y, x = float(r[str(lat)]), float(r[str(lon)])
        except (TypeError, ValueError):
            skipped += 1
            continue
        props = {k: v for k, v in r.items() if k not in (str(lat), str(lon))}
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [x, y]}, "properties": props})
    if not feats:
        raise RuntimeError("没有一行能解析出经纬度（%d 行都跳过了）" % skipped)
    return json.dumps({"type": "FeatureCollection", "features": feats},
                      ensure_ascii=False, indent=2, default=str), ".geojson"


_EMITTERS = {
    "csv": _em_csv, "tsv": _em_tsv, "json": _em_json, "jsonl": _em_jsonl,
    "html": _em_html, "text": _em_text, "markdown": _em_md, "sql": _em_sql,
    "xml": _em_xml, "yaml": _em_yaml, "php": _em_php, "js": _em_js,
    "python": _em_python, "vcf": _em_vcf, "ics": _em_ics, "geojson": _em_geojson,
}


def _export_op(fmt: str):
    """把一种导出格式绑成一支 op（UI 那边发下来的键取全族的并集）。"""
    def run(path, *, sheet=None, mode=None, table=None, types=None, batch=None,
            root_tag=None, row_tag=None, sheet_name=None, out=None, root: str | None = None):
        return table_export(path, format=fmt, sheet=sheet, mode=mode, table=table,
                            types=types, batch=batch, root_tag=root_tag, row_tag=row_tag,
                            sheet_name=sheet_name, out=out, root=root)
    run.__name__ = "table_export_" + fmt
    run.__doc__ = "一张表导出成 %s。" % fmt
    return run


def _import_op(fmt: str):
    def run(path, *, delimiter=None, sheet_name=None, out=None, root: str | None = None):
        return table_import(path, format=fmt, delimiter=delimiter,
                            sheet_name=sheet_name, out=out, root=root)
    run.__name__ = "table_import_" + fmt
    run.__doc__ = "%s 导入成一份 xlsx。" % fmt
    return run


# ---------------------------------------------------------------------------
# 工作簿本身的操作（工作表管理 / 图片提取 / 公式转值 / 概况）
#
# 上面那一族是「表 → 别的格式」，这一族动的是**工作簿的结构**，所以走 openpyxl 的
# workbook 对象而不是 DataFrame（DataFrame 看不见表名、图片、公式、超链接）。
# ---------------------------------------------------------------------------

def _open_book(path, root=None, data_only: bool = False):
    import openpyxl

    q = in_path(path, root)
    if q.suffix.lower().lstrip(".") not in ("xlsx", "xlsm", "xltx", "xltm"):
        raise RuntimeError("这一支只吃 .xlsx / .xlsm（旧格式先「转为 xlsx」）：%s" % q.name)
    return q, openpyxl.load_workbook(str(q), data_only=data_only)


def _book_out(q, book, sources, root, suffix=".xlsx"):
    target = pathlib.Path(str(q)).parent / ("%s%s" % (q.stem, suffix))
    dst = out_path(_avoid_clobber(target, sources), root)
    book.save(str(dst))
    return str(dst)


def xlsx_info(path, *, root: str | None = None) -> dict:
    """工作簿概况：表名、每张表的行列数、有没有公式/图片/合并单元格。**不产文件**。"""
    q, book = _open_book(path, root)
    sheets = []
    for name in book.sheetnames:
        ws = book[name]
        formulas = images = merged = 0
        for row in ws.iter_rows():
            for cell in row:
                if isinstance(cell.value, str) and cell.value.startswith("="):
                    formulas += 1
        images = len(getattr(ws, "_images", []) or [])
        merged = len(ws.merged_cells.ranges)
        sheets.append({"name": name, "rows": ws.max_row or 0, "cols": ws.max_column or 0,
                       "formulas": formulas, "images": images, "merged": merged})
    book.close()
    return {"file": q.name, "sheets": sheets, "sheet_count": len(sheets)}


def xlsx_sheet_names(path, *, out=None, root: str | None = None) -> str:
    """读出**所有工作表名**，一行一个写进文本。"""
    q, book = _open_book(path, root)
    names = list(book.sheetnames)
    book.close()
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_表名.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text("\n".join(names) + "\n", encoding="utf-8")
    return str(dst)


def xlsx_extract_sheet(path, *, sheet=None, out=None, root: str | None = None) -> str:
    """把**指定的一张工作表**单独存成一份新工作簿（其余表不带走）。"""
    if not sheet:
        raise RuntimeError("要指定抽哪张表（sheet=表名）")
    q, book = _open_book(path, root)
    if sheet not in book.sheetnames:
        names = "、".join(book.sheetnames)
        book.close()
        raise RuntimeError("这份工作簿里没有「%s」这张表（它有：%s）" % (sheet, names))
    for name in list(book.sheetnames):
        if name != sheet:
            del book[name]
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%s.xlsx" % (q.stem, _safe_name(sheet, "表")))
    return _book_out(target, book, [path], root)


def xlsx_manage_sheets(path, *, action="clean_empty", names=None, sheet=None,
                       out=None, root: str | None = None) -> str:
    """工作表管理：`clean_empty` 清掉空表 / `delete` 删指定表 / `rename` 改名 / `reorder` 按给的名字重排。

    `names` 是逗号分隔的表名（delete/rename/reorder 用）；`sheet` 是 rename 的**新名字**
    （`names` 里给旧名）。"""
    q, book = _open_book(path, root)
    picks = [x.strip() for x in str(names or "").split(",") if x.strip()]
    if action == "clean_empty":
        doomed = [n for n in book.sheetnames
                  if book[n].max_row <= 1 and book[n].max_column <= 1
                  and all(c.value in (None, "") for row in book[n].iter_rows() for c in row)]
        if not doomed:
            book.close()
            raise RuntimeError("没有空表可清（每张表都有内容）")
        if len(doomed) == len(book.sheetnames):
            book.close()
            raise RuntimeError("每张表都是空的——全删了就不是工作簿了，先确认一下源文件")
        for n in doomed:
            del book[n]
    elif action == "delete":
        if not picks:
            raise RuntimeError("delete 要给 names=表名,表名")
        missing = [n for n in picks if n not in book.sheetnames]
        if missing:
            book.close()
            raise RuntimeError("没有这些表：%s（它有：%s）" % ("、".join(missing), "、".join(book.sheetnames)))
        if len(picks) >= len(book.sheetnames):
            book.close()
            raise RuntimeError("会把表删光——留一张再删")
        for n in picks:
            del book[n]
    elif action == "rename":
        if not picks or not sheet:
            raise RuntimeError("rename 要给 names=旧表名 和 sheet=新表名")
        if picks[0] not in book.sheetnames:
            book.close()
            raise RuntimeError("没有「%s」这张表" % picks[0])
        book[picks[0]].title = _safe_name(sheet, "表")
    elif action == "reorder":
        if not picks:
            raise RuntimeError("reorder 要给 names=按想要的顺序列出全部表名")
        if set(picks) != set(book.sheetnames):
            book.close()
            raise RuntimeError("重排要给**全部**表名（现在给的是 %s，它实际有 %s）"
                               % ("、".join(picks), "、".join(book.sheetnames)))
        for i, n in enumerate(picks):
            book.move_sheet(n, offset=i - book.sheetnames.index(n))
    else:
        book.close()
        raise RuntimeError("不认识的动作：%s（有 clean_empty / delete / rename / reorder）" % action)
    return _book_out(q, book, [path], root)


def xlsx_add_sheets(path, *, names=None, count=None, prefix=None, out=None, root: str | None = None) -> str:
    """批量加工作表：给 `names`（逗号分隔）就按名字加；给 `count` 就加「表1…表N」（`prefix` 可换前缀）。"""
    q, book = _open_book(path, root)
    want = [x.strip() for x in str(names or "").split(",") if x.strip()]
    if not want:
        n = int(count or 0)
        if n < 1:
            raise RuntimeError("要么给 names=表名,表名，要么给 count=加几张")
        if n > 100:
            raise RuntimeError("一次最多加 100 张（现在是 %d）" % n)
        stem = _safe_name(prefix, "表") if prefix else "表"
        want = ["%s%d" % (stem, i) for i in range(1, n + 1)]
    made = 0
    for name in want:
        safe = _safe_name(name, "表")
        if safe in book.sheetnames:
            continue
        book.create_sheet(safe)
        made += 1
    if not made:
        book.close()
        raise RuntimeError("这些名字都已经有同名工作表了")
    return _book_out(q, book, [path], root)


def xlsx_extract_images(path, *, out_dir=None, root: str | None = None) -> list:
    """把工作簿里嵌的**图片**都抠出来（存在 `xl/media/` 里，按原后缀落盘）。"""
    import zipfile

    q = in_path(path, root)
    base = _default_dir(q, out_dir)
    outs = []
    with zipfile.ZipFile(str(q)) as z:
        media = [n for n in z.namelist() if n.startswith("xl/media/") and not n.endswith("/")]
        if not media:
            raise RuntimeError("这份工作簿里没有图片")
        _cap_outputs(len(media), "这次提取")
        for i, name in enumerate(sorted(media), start=1):
            ext = pathlib.Path(name).suffix or ".bin"
            target = base / ("%s_图%02d%s" % (q.stem, i, ext))
            dst = out_path(_avoid_clobber(target, [path]), root)
            dst.write_bytes(z.read(name))
            outs.append(str(dst))
    return outs


def xlsx_formula_to_value(path, *, out=None, root: str | None = None) -> str:
    """**公式转值**：把公式单元格换成它最后算出来的值。

    ⚠️ 两条边界要跟用户说清（这也是所有「在线公式转值」的真实口径）：
      ① 用的是**上次保存时缓存的值**——Excel/LibreOffice 存过的文件才有；openpyxl 现造的
         文件没有缓存，那些格子会变空。**我们不算公式**（真重算要 Excel/LibreOffice 引擎）。
      ② 转完就**不可逆**（公式没了）。所以产物是新文件，源文件一个字节不动。

    判「哪些格是公式」要**再按原样打开一次**：`data_only=True` 读到的只是缓存值，
    没缓存的格子看起来跟空单元格一模一样（`data_type` 也不是 `f`），照那个判会得出
    「这份文件没有公式」这种错结论。"""
    q, vals = _open_book(path, root, data_only=True)
    _, forms = _open_book(path, root)
    total = blanked = 0
    try:
        for ws_f, ws_v in zip(forms.worksheets, vals.worksheets):
            for row_f, row_v in zip(ws_f.iter_rows(), ws_v.iter_rows()):
                for cf, cv in zip(row_f, row_v):
                    if isinstance(cf.value, str) and cf.value.startswith("="):
                        total += 1
                        if cv.value is None:
                            blanked += 1
    finally:
        forms.close()
    if total == 0:
        vals.close()
        raise RuntimeError("这份工作簿里没有公式（不用转）")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_转值.xlsx" % q.stem)
    out_q = _book_out(target, vals, [path], root)
    vals.close()
    if blanked:
        raise RuntimeError("转好了（%s），但其中有 %d 个公式**没有缓存值**（这份文件没被 Excel 打开保存过），"
                           "它们现在是空的——打开源文件另存一次再来转" % (out_q, blanked))
    return out_q


# ---------------------------------------------------------------------------
# 从单元格里"捞东西"（手机号 / 邮箱 / 身份证 / 链接 / 超链接）
#
# 五支共用一套：遍历单元格 → 正则捞 → 一行一条写文本。`_EXTRACT_PATTERNS` 是那张表。
# 认不出来的**明说**（不静默产出空文件）——空产物比报错更难排查。
# ---------------------------------------------------------------------------

_ID_RE = r"[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]"
_EXTRACT_PATTERNS = {
    "phone": ("手机号", re.compile(r"(?<!\d)(?:\+?86[- ]?)?(1[3-9]\d{9})(?!\d)")),
    "email": ("邮箱", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")),
    "idcard": ("身份证号", re.compile(_ID_RE)),
    "url": ("链接", re.compile(r"https?://[^\s\"'<>）)】\]]+")),
    "ipv4": ("IP 地址", re.compile(r"(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])")),
}


def xlsx_extract_pattern(path, *, kind="phone", column=None, sheet=None, dedupe=True,
                         out=None, root: str | None = None) -> str:
    """从整张表（或指定一列）里按正则捞出某一类值，一行一条、可选去重。"""
    label, pattern = _EXTRACT_PATTERNS.get(kind) or (None, None)
    if pattern is None:
        raise RuntimeError("不认识的类型：%s（有：%s）" % (kind, "、".join(_EXTRACT_PATTERNS)))
    q, df = _read_table(path, sheet, root)
    if column:
        if column not in [str(c) for c in df.columns]:
            raise RuntimeError("这份表里没有「%s」这一列（它有：%s）"
                               % (column, "、".join(str(c) for c in df.columns)))
        cells = [v for v in df[column].tolist()]
    else:
        cells = [v for row in df.itertuples(index=False, name=None) for v in row]
    found = []
    for v in cells:
        if _is_blank(v):
            continue
        for m in pattern.finditer(_plain(v)):
            found.append(m.group(1) if m.groups() else m.group(0))
    if dedupe:
        seen, uniq = set(), []
        for x in found:
            if x not in seen:
                seen.add(x); uniq.append(x)
        found = uniq
    if not found:
        raise RuntimeError("这一%s里没找到%s" % ("列" if column else "张表", label))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%s.txt" % (q.stem, label))
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text("\n".join(found) + "\n", encoding="utf-8")
    return str(dst)


def xlsx_extract_hyperlinks(path, *, root: str | None = None) -> dict:
    """读**单元格超链接**（不是文本里的网址），返回 `{数量, 清单:[{表, 单元格, 显示文本, 目标}]}`。"""
    q, book = _open_book(path, root)
    items = []
    for ws in book.worksheets:
        for row in ws.iter_rows():
            for cell in row:
                link = getattr(cell, "hyperlink", None)
                if link is None:
                    continue
                items.append({"sheet": ws.title, "cell": cell.coordinate,
                              "text": "" if cell.value is None else str(cell.value),
                              "target": getattr(link, "target", None) or getattr(link, "location", "") or ""})
    book.close()
    if not items:
        raise RuntimeError("这份工作簿里没有超链接")
    return {"count": len(items), "items": items}


def _extract_op(kind: str):
    def run(path, *, column=None, sheet=None, dedupe=True, out=None, root: str | None = None):
        return xlsx_extract_pattern(path, kind=kind, column=column, sheet=sheet,
                                    dedupe=dedupe, out=out, root=root)
    run.__name__ = "xlsx_extract_" + kind
    run.__doc__ = "从表里捞出%s。" % _EXTRACT_PATTERNS[kind][0]
    return run


# ---------------------------------------------------------------------------
# 表格清洗 / 计算 / 对比 / 随机
#
# 这一族全是「读一张表 → 改一改 → 另存一份 xlsx」（不产文本），所以共用一个 `_table_out`：
# 产物落在源文件旁边、**永不覆盖源文件**，扩展名一律 .xlsx。
# ---------------------------------------------------------------------------

def _table_out(src, df, sources, root, suffix=".xlsx", sheet_name=None) -> str:
    target = pathlib.Path(str(src)).parent / ("%s%s" % (pathlib.Path(str(src)).stem, suffix))
    return _write_table(df, _avoid_clobber(target, sources), root, sheet_name=sheet_name)


def _as_columns(df, columns):
    """把「列1,列2」这种写法解析成真实列名（认不出来直接报，别静默跳过）。"""
    if not columns:
        return None
    want = [c.strip() for c in re.split(r"[,，]", str(columns)) if c.strip()]
    have = [str(c) for c in df.columns]
    missing = [w for w in want if w not in have]
    if missing:
        raise RuntimeError("这份表里没有这些列：%s（它有：%s）" % ("、".join(missing), "、".join(have)))
    return [next(c for c in df.columns if str(c) == w) for w in want]


def xlsx_type_convert(path, *, to="text", columns=None, sheet=None, out=None, root: str | None = None) -> str:
    """数值 ↔ 文本：`to="text"` 把数值写成文本（保住前导零、别变科学计数法）；`to="number"` 反过来。"""
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, columns) or list(df.columns)
    changed = 0
    for c in cols:
        if to == "text":
            new = df[c].map(lambda v: "" if _is_blank(v) else _plain(v))
        elif to == "number":
            def conv(v):
                if _is_blank(v):
                    return None
                s = re.sub(r"[,\s￥$¥]", "", _plain(v))
                try:
                    f = float(s)
                    return int(f) if f.is_integer() else f
                except ValueError:
                    return v
            new = df[c].map(conv)
        else:
            raise RuntimeError("to 只能是 text 或 number（现在是 %s）" % to)
        changed += int((new.astype(str) != df[c].astype(str)).sum())
        df[c] = new
    if changed == 0:
        raise RuntimeError("这些列本来就是%s，没什么可转的" % ("文本" if to == "text" else "数值"))
    return _table_out(q, df, [path], root)


def xlsx_drop_empty(path, *, what="rows", sheet=None, out=None, root: str | None = None) -> str:
    """删空行 / 空列（整行（列）都是空的才算）。"""
    import pandas as pd

    q, df = _read_table(path, sheet, root)
    before = df.shape
    if what == "rows":
        df = df.dropna(how="all")
        df = df[~(df.astype(str).apply(lambda r: r.str.strip().eq("").all(), axis=1))]
    elif what == "columns":
        df = df.dropna(axis=1, how="all")
        df = df.loc[:, ~(df.astype(str).apply(lambda c: c.str.strip().eq("").all()))]
    else:
        raise RuntimeError("what 只能是 rows 或 columns（现在是 %s）" % what)
    df = df.reset_index(drop=True)
    if df.shape == before:
        raise RuntimeError("没有空的%s可删（这份表本来就是实的）" % ("行" if what == "rows" else "列"))
    return _table_out(q, df, [path], root)


def xlsx_dedupe(path, *, columns=None, keep="first", sheet=None, out=None, root: str | None = None) -> str:
    """去重：不给 `columns` 就是**整行**去重；给了就按那几列判重（其余列跟着首次出现的那行走）。"""
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, columns)
    before = len(df)
    if keep not in ("first", "last"):
        raise RuntimeError("keep 只能是 first 或 last（现在是 %s）" % keep)
    df = df.drop_duplicates(subset=cols, keep=keep).reset_index(drop=True)
    if len(df) == before:
        raise RuntimeError("没有重复%s（%d 行全都是唯一的）" % ("行" if not cols else "值", before))
    return _table_out(q, df, [path], root)


def xlsx_blank_duplicate_cells(path, *, column=None, sheet=None, out=None, root: str | None = None) -> str:
    """「重复列数据移除」：指定列里**重复出现的值只留第一次**，其余格子清空（行不动）。"""
    if not column:
        raise RuntimeError("要指名按哪一列（column=列名）")
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    seen, blanks = set(), 0
    out_vals = []
    for v in df[cols[0]].tolist():
        key = _plain(v)
        if key and key in seen:
            out_vals.append(None); blanks += 1
        else:
            if key:
                seen.add(key)
            out_vals.append(v)
    if blanks == 0:
        raise RuntimeError("「%s」这一列没有重复值" % cols[0])
    df[cols[0]] = out_vals
    return _table_out(q, df, [path], root)


def xlsx_sort_column(path, *, column=None, desc=False, sheet=None, out=None, root: str | None = None) -> str:
    """按某一列排序（数值按数值排、文本按字典序；空值永远沉底）。"""
    if not column:
        raise RuntimeError("要指名按哪一列（column=列名）")
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    c = cols[0]
    numeric = df[c].map(lambda v: _is_blank(v) or _is_number(v))
    if bool(numeric.all()):
        keyed = df[c].map(lambda v: float("inf") if _is_blank(v) else float(re.sub(r"[,\s]", "", _plain(v))))
        order = keyed.sort_values(ascending=not desc).index
    else:
        order = df[c].map(lambda v: "" if _is_blank(v) else _plain(v)).sort_values(ascending=not desc).index
    return _table_out(q, df.loc[order].reset_index(drop=True), [path], root)


def _is_number(v) -> bool:
    try:
        float(re.sub(r"[,\s]", "", _plain(v)))
        return True
    except ValueError:
        return False


def xlsx_mask(path, *, column=None, mode="phone", sheet=None, out=None, root: str | None = None) -> str:
    """敏感信息脱敏：`mode` = phone（留前 3 后 4）/ idcard（留前 6 后 4）/ email（@ 前留 1 位）/ name（留姓）。"""
    if not column:
        raise RuntimeError("要指名脱敏哪一列（column=列名）")
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    hit = 0

    def mask(v):
        nonlocal hit
        if _is_blank(v):
            return v
        s = _plain(v)
        if not s:
            return v
        if mode == "phone":
            s2 = re.sub(r"(\d{3})\d{4}(\d{4})", r"\1****\2", s)
        elif mode == "idcard":
            s2 = re.sub(r"(\w{6})\w+(\w{4})", r"\1********\2", s)
        elif mode == "email":
            s2 = re.sub(r"([^@])[^@]*(@.*)", r"\1***\2", s)
        elif mode == "name":
            s2 = s[0] + "*" * max(1, len(s) - 1) if len(s) > 1 else s
        else:
            raise RuntimeError("mode 只能是 phone / idcard / email / name（现在是 %s）" % mode)
        if s2 != s:
            hit += 1
        return s2

    df[cols[0]] = df[cols[0]].map(mask)
    if hit == 0:
        raise RuntimeError("「%s」这一列没有能按「%s」脱敏的内容" % (cols[0], mode))
    return _table_out(q, df, [path], root)


def xlsx_split_column(path, *, column=None, delimiter=",", into=None, sheet=None,
                      out=None, root: str | None = None) -> str:
    """按分隔符把**一列拆成多列**（拆出来的列就叫「原名_1、原名_2…」）。"""
    if not column:
        raise RuntimeError("要指名拆哪一列（column=列名）")
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    c = cols[0]
    sep = delimiter if delimiter else ","
    parts = df[c].map(lambda v: [] if _is_blank(v) else [x.strip() for x in _plain(v).split(sep)])
    width = max((len(x) for x in parts), default=0)
    if width < 2:
        raise RuntimeError("「%s」这一列按「%s」切不开（一行都没切成两段）" % (c, sep))
    if into:
        width = int(into)
    if width > 64:
        raise RuntimeError("会拆出 %d 列（上限 64），先确认分隔符对不对" % width)
    at = list(df.columns).index(c)
    for i in range(width):
        name = "%s_%d" % (c, i + 1)
        vals = [p[i] if i < len(p) else None for p in parts]
        df.insert(at + 1 + i, name, vals)
    return _table_out(q, df, [path], root)


def xlsx_merge_columns(path, *, columns=None, sep="", name=None, keep_source=True,
                       sheet=None, out=None, root: str | None = None) -> str:
    """把**多列拼成一列**（`sep` 是连接符）。`keep_source=False` 就把原来那几列删掉。"""
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, columns)
    if not cols or len(cols) < 2:
        raise RuntimeError("至少要给两列（columns=列1,列2）")
    joined = df[cols].map(lambda v: "" if _is_blank(v) else _plain(v)).agg(str(sep).join, axis=1)
    new_name = _safe_name(name, "合并列") if name else "%s_合并" % str(cols[0])
    at = list(df.columns).index(cols[-1])
    if not keep_source:
        df = df.drop(columns=cols)
        at = min(at, len(df.columns))
    df.insert(at, new_name, joined)
    return _table_out(q, df, [path], root)


def xlsx_wrap_column(path, *, column=None, per=3, sheet=None, out=None, root: str | None = None) -> str:
    """「一列转多列」：把这一列按每行 `per` 个折成多列（排长名单用）。"""
    if not column:
        raise RuntimeError("要指名折哪一列（column=列名）")
    n = int(per or 0)
    if n < 2:
        raise RuntimeError("per 要 ≥2（现在是 %s）" % per)
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    vals = df[cols[0]].tolist()
    rows = [vals[i:i + n] for i in range(0, len(vals), n)]
    grid = [r + [None] * (n - len(r)) for r in rows]
    outdf = __import__("pandas").DataFrame(grid, columns=["%s_%d" % (cols[0], i + 1) for i in range(n)])
    return _table_out(q, outdf, [path], root)


def xlsx_transpose(path, *, sheet=None, out=None, root: str | None = None) -> str:
    """行列转置（第一行变第一列）。表头会变成一列普通的值——转置就是这样。"""
    q, df = _read_table(path, sheet, root)
    if df.shape[0] > 5000 or df.shape[1] > 5000:
        raise RuntimeError("这张表 %d×%d，转置后一边会超过 5000，先想清楚要不要转" % df.shape)
    t = df.transpose()
    t.columns = [str(c) for c in t.iloc[0]] if len(t) else []
    t = t.iloc[1:] if len(t) else t
    return _table_out(q, t.reset_index(drop=True), [path], root, sheet_name="转置")


def xlsx_find_replace(path, *, find=None, replace="", column=None, regex=False, sheet=None,
                      out=None, root: str | None = None) -> str:
    """查找替换（默认整张表所有列；给了 `column` 就只动那一列）。`regex=True` 时 `find` 当正则。"""
    if find is None or find == "":
        raise RuntimeError("要给要找的内容（find=…）")
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column) or list(df.columns)
    hit = 0
    pat = re.compile(str(find)) if regex else None

    def sub(v):
        nonlocal hit
        if _is_blank(v):
            return v
        s = _plain(v)
        s2 = pat.sub(str(replace), s) if pat else s.replace(str(find), str(replace))
        if s2 != s:
            hit += 1
        return s2

    for c in cols:
        df[c] = df[c].map(sub)
    if hit == 0:
        raise RuntimeError("没找到「%s」（一个单元格都没匹配上）" % find)
    return _table_out(q, df, [path], root)


def xlsx_filter_rows(path, *, column=None, op="contains", value="", sheet=None,
                     out=None, root: str | None = None) -> str:
    """条件筛选：留下满足条件的行。`op` = contains / equals / not_equals / gt / lt / regex / not_empty。"""
    if not column:
        raise RuntimeError("要指名按哪一列筛（column=列名）")
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    c = cols[0]

    def keep(v):
        s = "" if _is_blank(v) else _plain(v)
        if op == "contains":
            return str(value) in s
        if op == "equals":
            return s == str(value)
        if op == "not_equals":
            return s != str(value)
        if op == "not_empty":
            return s.strip() != ""
        if op == "regex":
            return re.search(str(value), s) is not None
        if op in ("gt", "lt"):
            try:
                a, b = float(re.sub(r"[,\s]", "", s)), float(re.sub(r"[,\s]", "", str(value)))
            except ValueError:
                return False
            return a > b if op == "gt" else a < b
        raise RuntimeError("op 只能是 contains / equals / not_equals / gt / lt / regex / not_empty（现在是 %s）" % op)

    outdf = df[df[c].map(keep)].reset_index(drop=True)
    if outdf.empty:
        raise RuntimeError("一行都没筛出来（条件是不是写反了？）")
    return _table_out(q, outdf, [path], root)


def xlsx_clean_text(path, *, columns=None, trim=True, collapse=True, invisible=True,
                    fullwidth=False, sheet=None, out=None, root: str | None = None) -> str:
    """文本清洗：去首尾空白 / 连续空白合一 / 去不可见字符（零宽、BOM、不间断空格）/ 全角转半角。"""
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, columns) or list(df.columns)
    hit = 0

    def clean(v):
        nonlocal hit
        if not isinstance(v, str):
            return v
        s = v
        if trim:
            s = s.strip()
        if collapse:
            s = re.sub(r"[ \t　]+", " ", s)
        if invisible:
            s = re.sub(r"[​-‏﻿ \x00-\x08\x0b\x0c\x0e-\x1f]", "", s)
        if fullwidth:
            s = "".join(chr(ord(ch) - 0xFEE0) if 0xFF01 <= ord(ch) <= 0xFF5E else
                        (" " if ch == "　" else ch) for ch in s)
        if s != v:
            hit += 1
        return s

    for c in cols:
        df[c] = df[c].map(clean)
    if hit == 0:
        raise RuntimeError("这些列本来就干净（没有多余空白或不可见字符）")
    return _table_out(q, df, [path], root)


def xlsx_datetime_to_text(path, *, columns=None, fmt="%Y-%m-%d %H:%M:%S", sheet=None,
                          out=None, root: str | None = None) -> str:
    """日期时间 → 文本（按 `fmt` 格式化，默认「2026-10-05 13:04:00」）。"""
    import datetime as _dt

    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, columns) or list(df.columns)
    hit = 0

    def conv(v):
        nonlocal hit
        if isinstance(v, (_dt.datetime, _dt.date)):
            hit += 1
            return v.strftime(fmt)
        return v

    for c in cols:
        df[c] = df[c].map(conv)
    if hit == 0:
        raise RuntimeError("这几列里没有日期时间（可能是文本形式的日期，先用「查找替换」把它整成日期）")
    return _table_out(q, df, [path], root)


def xlsx_reorder_columns(path, *, order=None, sheet=None, out=None, root: str | None = None) -> str:
    """调列序：`order` 按想要的先后列出列名（没列到的**跟在后面**，不会被丢掉）。"""
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, order)
    if not cols:
        raise RuntimeError("要按想要的顺序列出列名（order=列1,列2,…）")
    rest = [c for c in df.columns if c not in cols]
    return _table_out(q, df[cols + rest], [path], root)


# ---- 计算与统计 -----------------------------------------------------------

def _to_number(s: str):
    """「1,234.5 元」「￥88」「3.2kg」都能取到数——这是「带单位求和」那一支的核心。"""
    m = re.search(r"-?\d[\d,]*\.?\d*", str(s))
    if not m:
        return None
    try:
        return float(m.group(0).replace(",", ""))
    except ValueError:
        return None


def xlsx_sum(path, *, column=None, mode="plain", sheet=None, out=None, root: str | None = None) -> str:
    """求和：在表尾追一行「合计」。

    `mode="plain"` 认纯数字；`"units"` 认「1.5kg / 3 元」这种带单位的；`"thousands"` 认
    「1,234.5」这种带千位分隔符的（`plain` 其实也能认，单列出来是为了让卡片上的话对得上）。"""
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    if not cols:
        raise RuntimeError("要指名对哪几列求和（column=列名）")
    total_row = {str(c): None for c in df.columns}
    sums = {}
    for c in cols:
        vals = [_to_number(_plain(v)) for v in df[c].tolist() if not _is_blank(v)]
        vals = [v for v in vals if v is not None]
        if not vals:
            raise RuntimeError("「%s」这一列里没有能求和的数（%s 模式）" % (c, mode))
        sums[str(c)] = sum(vals)
    if not sums:
        raise RuntimeError("没有可求和的列")
    # 「合计」这两个字放哪：**放在一个没被求和的列上**。若所有列都在求和，
    # 就不能占任何一格——占了那格就等于把那一列的合计吃掉（原来就是这么错的）。
    label_col = next((str(c) for c in df.columns if str(c) not in sums), None)
    if label_col is not None:
        total_row[label_col] = "合计"
    for k, v in sums.items():
        total_row[k] = int(v) if float(v).is_integer() else round(v, 6)
    outdf = __import__("pandas").concat([df, __import__("pandas").DataFrame([total_row])], ignore_index=True)
    return _table_out(q, outdf, [path], root)


def xlsx_group_by(path, *, keys=None, values=None, agg="sum", sheet=None,
                  out=None, root: str | None = None) -> str:
    """按列分组汇总：`keys` 分组列，`values` 汇总列，`agg` = sum / count / mean / max / min。"""
    q, df = _read_table(path, sheet, root)
    kcols = _as_columns(df, keys)
    vcols = _as_columns(df, values)
    if not kcols:
        raise RuntimeError("要指名按哪几列分组（keys=列名）")
    if agg not in ("sum", "count", "mean", "max", "min", "nunique"):
        raise RuntimeError("agg 只能是 sum / count / mean / max / min / nunique（现在是 %s）" % agg)
    if not vcols:
        vcols = [c for c in df.columns if c not in kcols]
        if not vcols:
            raise RuntimeError("除了分组列没有别的列可汇总")
    if agg in ("sum", "mean") and not all(_is_number(v) or _is_blank(v)
                                          for c in vcols for v in df[c].tolist()):
        # 带单位的列让它走 _to_number
        work = df.copy()
        for c in vcols:
            work[c] = work[c].map(lambda v: None if _is_blank(v) else _to_number(_plain(v)))
        grouped = work.groupby([str(c) for c in kcols], dropna=False, sort=False)[
            [str(c) for c in vcols]].agg(agg).reset_index()
    else:
        grouped = df.groupby([str(c) for c in kcols], dropna=False, sort=False)[
            [str(c) for c in vcols]].agg(agg).reset_index()
    if grouped.empty:
        raise RuntimeError("分组之后一行都没有")
    return _table_out(q, grouped, [path], root, sheet_name="汇总")


def xlsx_describe(path, *, sheet=None, out=None, root: str | None = None) -> str:
    """数据统计：每一列给 非空数 / 唯一值数 / 最小 / 最大 / 平均（认得出数才算后三个）。"""
    import pandas as pd

    q, df = _read_table(path, sheet, root)
    rows = []
    for c in df.columns:
        s = df[c]
        nums = [_to_number(_plain(v)) for v in s.tolist() if not _is_blank(v)]
        nums = [x for x in nums if x is not None]
        rows.append({
            "列名": str(c),
            "非空": int(s.notna().sum()),
            "空值": int(s.isna().sum()),
            "唯一值": int(s.nunique(dropna=True)),
            "最小": min(nums) if nums else None,
            "最大": max(nums) if nums else None,
            "平均": round(sum(nums) / len(nums), 4) if nums else None,
            "类型": "数值" if len(nums) == int(s.notna().sum()) and nums else "文本",
        })
    return _table_out(q, pd.DataFrame(rows), [path], root, sheet_name="统计")


# ---- 多表对比 -------------------------------------------------------------

def xlsx_diff(left, right, *, key=None, out=None, root: str | None = None) -> str:
    """**逐格对比两份表**，产出「差异表」（列：行 / 列 / 左值 / 右值 / 差异类型）。

    给了 `key` 就按它对齐（两边都有这一列、且值唯一）；不给就按行号对齐。"""
    ql, dl = _read_table(left, None, root)
    qr, dr = _read_table(right, None, root)
    lcols = [str(c) for c in dl.columns]
    rcols = [str(c) for c in dr.columns]
    if key:
        if key not in lcols or key not in rcols:
            raise RuntimeError("两边都得有「%s」这一列（左：%s / 右：%s）" % (key, "、".join(lcols), "、".join(rcols)))
        if dl[key].duplicated().any() or dr[key].duplicated().any():
            raise RuntimeError("「%s」在至少一边有重复值，对不齐——先按它去重" % key)
        dl = dl.set_index(key); dr = dr.set_index(key)
        index = [k for k in dl.index if k in set(dr.index)]
        left_only = [k for k in dl.index if k not in set(dr.index)]
        right_only = [k for k in dr.index if k not in set(dl.index)]
    else:
        index = list(range(min(len(dl), len(dr))))
        left_only, right_only = [], []
        if len(dl) != len(dr):
            left_only = ["第%d行(左)" % (i + 1) for i in range(min(len(dl), len(dr)), len(dl))]
            right_only = ["第%d行(右)" % (i + 1) for i in range(min(len(dl), len(dr)), len(dr))]
    import pandas as pd

    rows = []
    # ⚠️ 比的时候要把**关键列**排除掉：`set_index(key)` 之后它已经不在列里了，
    #    还拿它去索引会 KeyError（判据里那条 test_diff_two_sheets... 就是这么抓到的）
    for k in index:
        lrow = dl.loc[k] if key else dl.iloc[k]
        rrow = dr.loc[k] if key else dr.iloc[k]
        for c in lcols:
            if c not in rcols or c == key:
                continue
            a, b = _plain(lrow[c]), _plain(rrow[c])
            if a != b:
                rows.append({"行": k, "列": c, "左值": a, "右值": b, "差异类型": "值不同"})
    for k in left_only:
        rows.append({"行": k, "列": "—", "左值": "有", "右值": "", "差异类型": "只在左表"})
    for k in right_only:
        rows.append({"行": k, "列": "—", "左值": "", "右值": "有", "差异类型": "只在右表"})
    if not rows:
        raise RuntimeError("两份表逐格一样（没有差异）")
    target = ql.parent / ("%s_差异.xlsx" % ql.stem)
    return _write_table(pd.DataFrame(rows), _avoid_clobber(target, [left, right]), root, sheet_name="差异")


def xlsx_multi_dedupe(paths, *, keep="unique", out=None, root: str | None = None) -> str:
    """多份表合到一起：`keep="unique"` 只留**没重复过**的行；`keep="duplicates"` 只留**重复出现**的行。

    判重按**整行**（列名取并集，缺的补空）。"""
    import pandas as pd

    if not paths or len(paths) < 2:
        raise RuntimeError("这一支要选两份以上")
    frames = [_read_table(p, None, root)[1].assign(__源文件=pathlib.Path(str(p)).name) for p in paths]
    merged = pd.concat(frames, ignore_index=True)
    cols = [c for c in merged.columns if c != "__源文件"]
    dup_mask = merged.duplicated(subset=cols, keep=False)
    outdf = merged[~dup_mask] if keep == "unique" else merged[dup_mask]
    if keep == "duplicates":
        outdf = outdf.sort_values(by=cols, kind="stable")
    outdf = outdf.reset_index(drop=True)
    if outdf.empty:
        raise RuntimeError("没有%s的行" % ("不重复" if keep == "unique" else "重复"))
    first = pathlib.Path(str(paths[0]))
    target = first.parent / ("%s_%s.xlsx" % (first.stem, "去重" if keep == "unique" else "重复行"))
    return _write_table(outdf, _avoid_clobber(target, list(paths)), root, sheet_name="结果")


def xlsx_compare_files(paths, *, out=None, root: str | None = None) -> str:
    """多份表的**列对比**：一张表列出「列名 × 每份文件有没有」+ 各文件行列数。"""
    import pandas as pd

    if not paths or len(paths) < 2:
        raise RuntimeError("这一支要选两份以上")
    books = [(pathlib.Path(str(p)).name, _read_table(p, None, root)[1]) for p in paths]
    allcols = []
    for _, df in books:
        for c in df.columns:
            if str(c) not in allcols:
                allcols.append(str(c))
    rows = []
    for c in allcols:
        row = {"列名": c}
        for name, df in books:
            row[name] = "有" if c in [str(x) for x in df.columns] else ""
        rows.append(row)
    for name, df in books:
        rows.append({"列名": "**共 %d 行 × %d 列**" % df.shape, name: "✔"})
    target = pathlib.Path(str(paths[0])).parent / ("%s_列对比.xlsx" % pathlib.Path(str(paths[0])).stem)
    return _write_table(pd.DataFrame(rows), _avoid_clobber(target, list(paths)), root, sheet_name="列对比")


# ---- 随机 / 测试数据 ------------------------------------------------------

def xlsx_sample(path, *, count=None, percent=None, sheet=None, out=None, root: str | None = None) -> str:
    """随机抽样（按行数 `count` 或百分比 `percent`，抽完保持原来的行序）。"""
    import random

    q, df = _read_table(path, sheet, root)
    n = len(df)
    if count:
        k = int(count)
    elif percent:
        k = max(1, round(n * float(percent) / 100.0))
    else:
        raise RuntimeError("要么给 count（抽几行），要么给 percent（抽百分之几）")
    if k < 1:
        raise RuntimeError("抽样行数要 ≥1")
    if k >= n:
        raise RuntimeError("要抽 %d 行，但这份表只有 %d 行——那就不是抽样了" % (k, n))
    picks = sorted(random.sample(range(n), k))
    return _table_out(q, df.iloc[picks].reset_index(drop=True), [path], root)


def xlsx_shuffle(path, *, sheet=None, out=None, root: str | None = None) -> str:
    """随机打乱行序（抽奖、随机分组前那一步）。"""
    q, df = _read_table(path, sheet, root)
    if len(df) < 2:
        raise RuntimeError("只有一行，打不乱")
    return _table_out(q, df.sample(frac=1.0).reset_index(drop=True), [path], root)


_MOCK_POOLS = {
    "name": ("姓名", ["张伟", "王芳", "李娜", "刘洋", "陈静", "杨帆", "赵磊", "周敏"]),
    "phone": ("手机", ["138", "139", "150", "186", "199"]),
    "email": ("邮箱", None),
    "idcard": ("身份证", None),
    "date": ("日期", None),
    "city": ("城市", ["北京", "上海", "广州", "深圳", "成都", "杭州", "武汉", "西安"]),
    "company": ("公司", ["XX科技", "YY贸易", "ZZ实业", "AA网络"]),
}


def xlsx_mock_data(path, *, rows=50, out=None, root: str | None = None) -> str:
    """**按这份表的表头生成假数据**（列名认得出类型就按类型造：姓名/手机/邮箱/身份证/日期/城市/公司，

    其余列一律造「列名_序号」这种文本）。行数由 `rows` 给。"""
    import datetime as _dt
    import random

    q, df = _read_table(path, None, root)
    if df.shape[1] == 0:
        raise RuntimeError("这份表没有表头，造不出对应列")
    n = int(rows or 0)
    if n < 1 or n > 100000:
        raise RuntimeError("rows 要在 1…100000 之间（现在是 %s）" % rows)
    outdf = __import__("pandas").DataFrame()
    for c in df.columns:
        label = str(c)
        low = label.lower()
        if any(k in low for k in ("姓名", "name", "名字")):
            pool = _MOCK_POOLS["name"][1]
            outdf[label] = [random.choice(pool) for _ in range(n)]
        elif any(k in low for k in ("手机", "电话", "phone", "tel")):
            # ⚠️ 池子里存的是**三位前缀**（138/139…），别再多切一刀——切了就成 10 位的假号码
            outdf[label] = ["%s%08d" % (random.choice(_MOCK_POOLS["phone"][1]), random.randint(0, 99999999))
                            for _ in range(n)]
        elif any(k in low for k in ("邮箱", "email", "mail")):
            outdf[label] = ["user%03d@example.com" % i for i in range(1, n + 1)]
        elif any(k in low for k in ("身份证", "idcard", "id_card")):
            outdf[label] = ["11010119900101%04d" % random.randint(0, 9999) for _ in range(n)]
        elif any(k in low for k in ("日期", "时间", "date", "time")):
            base = _dt.date(2026, 1, 1)
            outdf[label] = [(base + _dt.timedelta(days=random.randint(0, 364))).isoformat() for _ in range(n)]
        elif any(k in low for k in ("城市", "city", "地区")):
            pool = _MOCK_POOLS["city"][1]
            outdf[label] = [random.choice(pool) for _ in range(n)]
        elif any(k in low for k in ("公司", "单位", "company")):
            pool = _MOCK_POOLS["company"][1]
            outdf[label] = [random.choice(pool) for _ in range(n)]
        else:
            outdf[label] = ["%s_%d" % (label, i) for i in range(1, n + 1)]
    target = q.parent / ("%s_假数据.xlsx" % q.stem)
    return _write_table(outdf, _avoid_clobber(target, [path]), root, sheet_name="假数据")


def xlsx_create_files(path, *, count=3, out_dir=None, root: str | None = None) -> list:
    """**批量创建多份工作簿**（按源文件复制，名字带序号）——发模板、做台账这类活的第一步。"""
    import shutil as _sh

    q = in_path(path, root)
    n = int(count or 0)
    if n < 1 or n > MAX_PARTS:
        raise RuntimeError("count 要在 1…%d 之间（现在是 %s）" % (MAX_PARTS, count))
    base = _default_dir(q, out_dir)
    outs = []
    for i in range(1, n + 1):
        target = base / ("%s_%02d%s" % (q.stem, i, q.suffix))
        dst = out_path(_avoid_clobber(target, [path]), root)
        _sh.copy2(str(q), str(dst))
        outs.append(str(dst))
    return outs


# ---------------------------------------------------------------------------
# PDF 的结构编辑 / 优化 / 查看（pdf24 那一族里能用现成库做掉的部分）
#
# 两条实现要点，后面每个函数都靠它们：
#   ① **拼版靠 Form XObject**：`page.as_form_xobject()` 把一页变成可复用的图元，
#      再用内容流里的 `cm` 矩阵放到纸上任意位置——N-up、对半裁、改纸面尺寸都是它。
#   ② **贴图靠 Image XObject + SMask**：带透明的 PNG 要拆成「RGB 底 + 灰度蒙版」两股流，
#      不拆就是一块黑底（水印那支的全部难度就在这）。
# ---------------------------------------------------------------------------

_PAPERS = {
    "a3": (841.89, 1190.55), "a4": (595.28, 841.89), "a5": (419.53, 595.28),
    "letter": (612.0, 792.0), "legal": (612.0, 1008.0),
}


def _paper(name, orientation="portrait"):
    key = str(name or "a4").lower().lstrip(".")
    if key not in _PAPERS:
        raise RuntimeError("不认识的纸型：%s（有：%s）" % (name, "、".join(sorted(_PAPERS))))
    w, h = _PAPERS[key]
    return (h, w) if str(orientation).startswith(("land", "横")) else (w, h)


def _nm(s):
    """`pikepdf.Name(...)` 要求**带前导斜杠**（`/MediaBox`）。动态拼出来的名字统一走这里补，
    免得每处都写 `"/" + x` 而漏掉一处——漏掉时抛的是 `Name objects must begin with '/'`，
    看着像库的毛病。"""
    t = str(s)
    return pj.Name(t if t.startswith("/") else "/" + t)


def _page_box(page):
    box = page.obj.get(pj.Name.MediaBox) or pj.Array([0, 0, 612, 792])
    x0, y0, x1, y1 = [float(v) for v in box]
    return x0, y0, x1 - x0, y1 - y0


def _add_form(page, pdf, name, form):
    res = page.obj.get(pj.Name.Resources)
    if res is None:
        res = pdf.make_indirect(pj.Dictionary())
        page.obj[pj.Name.Resources] = res
    xo = res.get(pj.Name.XObject)
    if xo is None:
        xo = pdf.make_indirect(pj.Dictionary())
        res[pj.Name.XObject] = xo
    # ⚠️ 从**别的文档**拿来的 Form XObject 必须先 copy_foreign 才放得进来，否则抛
    #    ForeignObjectError（拼版/对半裁/改纸面尺寸都是跨文档搬页）。
    #    反过来——**同一份文档**里的对象调 copy_foreign 也会被拒
    #    （`called with object from this pikepdf.Pdf`）。
    #    判「是不是同一份」不能比 Python 包装对象（`form.pdf is pdf` 恒为假——每次取都是新包装），
    #    所以**试一次、被拒就用原件**。
    try:
        target = pdf.copy_foreign(form)
    except pj.ForeignObjectError:
        target = form
    xo[_nm(name)] = target


def _draw(pdf, page, body: bytes):
    page.contents_add(pj.Stream(pdf, body), prepend=False)


def _fit_matrix(sw, sh, dx, dy, dw, dh):
    """把 (sw×sh) 等比放进 (dx,dy,dw,dh) 这个格子并居中 → `cm` 的六个数。"""
    s = min(dw / max(sw, 1e-6), dh / max(sh, 1e-6))
    tx = dx + (dw - sw * s) / 2.0
    ty = dy + (dh - sh * s) / 2.0
    return s, tx, ty


def pdf_to_txt(path, *, pages=None, out=None, root: str | None = None) -> str:
    """**PDF → 纯文本**：把文本层抽出来落成一份 .txt（工具箱这一族一律产文件，不只在屏上显示）。

    扫描件抽不出字——**明确报错**，别给用户一个空文件。"""
    body = pdf_extract_text(path, pages=pages, root=root)
    if not body:
        raise RuntimeError("这份 PDF 没有文本层（多半是扫描件），抽不出字——要么先做 OCR，要么换一份")
    q = in_path(path, root)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text(body + "\n", encoding="utf-8")
    return str(dst)



def pdf_extract_pages(path, *, pages=None, target="pdf", fmt="png", dpi=150, out=None,
                      out_dir=None, root: str | None = None):
    """**抽取指定页面**：`target="pdf"` 抽成**一份**新 PDF（页序照你写的顺序）；
    `target="images"` 抽成图片（每页一张，与「PDF 转图片」同一条路）。

    ⚠️ 与「拆分 PDF」的分工：拆分是**按规则切成多份**；这一支是**挑几页拼成一份**。
    页范围写法一样：`1-3,5`。"""
    q = in_path(path, root)
    # ⚠️ 这一支**必须点名页码**：`parse_pages` 缺省是「全部页」，不拦的话「不写页范围」
    #    会静默产出一份整份复制件——那不像「抽取」，容易被当成工具没生效。
    if not str(pages or "").strip():
        raise RuntimeError("要写清抽哪几页（比如 1-3,5）；不写就等于整份复制一遍")
    tgt = str(target or "pdf").lower()
    if tgt in ("img", "image", "images", "图片"):
        return pdf_to_images(path, fmt=fmt, dpi=dpi, pages=pages, out_dir=out_dir, root=root)
    if tgt not in ("pdf",):
        raise RuntimeError("target 只能是 pdf 或 images（现在是 %s）" % target)
    doc = open_pdf(path, root)
    try:
        picks = parse_pages(pages, len(doc.pages), "pages")
        if not picks:
            raise RuntimeError("一页都没选中（pages 写成像 1-3,5 这样）")
        outpdf = pj.Pdf.new()
        for i in picks:
            outpdf.pages.append(doc.pages[i])
        target_path = pathlib.Path(str(out)) if out else q.parent / ("%s_抽取%02d页.pdf" % (q.stem, len(picks)))
        return save_pdf(outpdf, _avoid_clobber(target_path, [path]), root)
    finally:
        close(doc)


def pdf_pages_per_sheet(path, *, per=2, paper="a4", orientation="portrait", border=False,
                        out=None, root: str | None = None) -> str:
    """**N 页合一张**（2/4/6/9/16 合一），省纸打印用。顺序按阅读顺序（从左到右、从上到下）。"""
    n = int(per or 0)
    grid = {2: (1, 2), 4: (2, 2), 6: (2, 3), 9: (3, 3), 16: (4, 4)}.get(n)
    if not grid:
        raise RuntimeError("per 只能是 2 / 4 / 6 / 9 / 16（现在是 %s）" % per)
    rows, cols = grid
    if str(orientation).startswith(("land", "横")):
        rows, cols = cols, rows
    q = in_path(path, root)
    src = pj.open(str(q))
    pw, ph = _paper(paper, orientation)
    outpdf = pj.Pdf.new()
    cw, ch = pw / cols, ph / rows
    try:
        for start in range(0, len(src.pages), n):
            newsheet = outpdf.add_blank_page(page_size=(pw, ph))
            for k, page in enumerate(src.pages[start:start + n]):
                r, c = divmod(k, cols)
                x0, y0, sw, sh = _page_box(page)
                s, tx, ty = _fit_matrix(sw, sh, c * cw, (rows - 1 - r) * ch, cw, ch)
                name = "Fm%d" % k
                _add_form(newsheet, outpdf, name, page.as_form_xobject())
                body = ("q %.4f 0 0 %.4f %.4f %.4f cm /%s Do Q\n" % (s, s, tx - x0 * s, ty - y0 * s, name)).encode()
                if border:
                    body += ("q 0.6 w 0.7 G %.2f %.2f %.2f %.2f re S Q\n"
                             % (c * cw + 2, (rows - 1 - r) * ch + 2, cw - 4, ch - 4)).encode()
                _draw(outpdf, newsheet, body)
    finally:
        src.close()
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%dup.pdf" % (q.stem, n))
    return save_pdf(outpdf, _avoid_clobber(target, [path]), root)


def pdf_halve_pages(path, *, axis="vertical", out=None, root: str | None = None) -> str:
    """**对半裁纸**：每页切成两张（`axis="vertical"` 左右切 / `"horizontal"` 上下切）。

    用于扫描件一页拍了两面、或者想 A4 印 A5。裁的是**显示区域**，内容一个字节没丢。"""
    q = in_path(path, root)
    src = pj.open(str(q))
    outpdf = pj.Pdf.new()
    vert = not str(axis).startswith(("hor", "横"))
    try:
        for pi, page in enumerate(src.pages):
            x0, y0, w, h = _page_box(page)
            form = page.as_form_xobject()
            for half in (0, 1):
                if vert:
                    size = (w / 2.0, h)
                    dx, dy = (-w / 2.0 if half else 0.0), 0.0
                else:
                    size = (w, h / 2.0)
                    dx, dy = 0.0, (0.0 if half else -h / 2.0)
                newp = outpdf.add_blank_page(page_size=size)
                name = "FmP%d" % pi
                _add_form(newp, outpdf, name, form)
                _draw(outpdf, newp, ("q 1 0 0 1 %.4f %.4f cm /%s Do Q\n" % (dx - x0, dy - y0, name)).encode())
    finally:
        src.close()
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_对半.pdf" % q.stem)
    return save_pdf(outpdf, _avoid_clobber(target, [path]), root)


def pdf_assemble(paths, *, how="interleave", out=None, root: str | None = None) -> str:
    """多份 PDF **重排成一份**：`interleave` 交错（1a 2a 3a 1b 2b 3b）、`reverse` 倒页、`booklet` 书册序。

    `booklet` 给的是「一张纸折两页」的印张顺序（第 i 张配第 n-1-i 页）——双面打印对折成册用。"""
    if not paths or len(paths) < 2:
        raise RuntimeError("这一支要选两份以上")
    books = []
    try:
        for p in paths:
            books.append(pj.open(str(in_path(p, root))))
        order = []
        if how == "interleave":
            lists = [[(bi, pi) for pi in range(len(b.pages))] for bi, b in enumerate(books)]
            longest = max(len(x) for x in lists)
            for i in range(longest):
                for lst in lists:
                    if i < len(lst):
                        order.append(lst[i])
        elif how == "reverse":
            for bi, b in enumerate(books):
                order += [(bi, pi) for pi in range(len(b.pages) - 1, -1, -1)]
        elif how == "booklet":
            flat = [(bi, pi) for bi, b in enumerate(books) for pi in range(len(b.pages))]
            n = len(flat)
            pad = (-n) % 4
            flat += [None] * pad
            half = len(flat) // 2
            for i in range(half):
                if i % 2 == 0:
                    order += [flat[half + i], flat[half - 1 - i]]
                else:
                    order += [flat[half - 1 - i], flat[half + i]]
            order = [x for x in order if x]
        else:
            raise RuntimeError("how 只能是 interleave / reverse / booklet（现在是 %s）" % how)
        outpdf = pj.Pdf.new()
        for bi, pi in order:
            outpdf.pages.append(books[bi].pages[pi])
        target = pathlib.Path(str(out)) if out else pathlib.Path(str(paths[0])).parent / (
            "%s_装订.pdf" % pathlib.Path(str(paths[0])).stem)
        return save_pdf(outpdf, _avoid_clobber(target, list(paths)), root)
    finally:
        for b in books:
            b.close()


def pdf_bookmark(path, *, entries=None, out=None, root: str | None = None) -> str:
    """**写书签（大纲）**：`entries` 一行一条「标题:页码」（页码从 1 起，不给页码就顺排）。"""
    lines = [x.strip() for x in str(entries or "").splitlines() if x.strip()]
    if not lines:
        raise RuntimeError("要写书签内容（一行一条「标题:页码」）")
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        total = len(pdf.pages)
        items = []
        for i, line in enumerate(lines, start=1):
            if ":" in line or "：" in line:
                title, _, pageno = re.split(r"[:：]", line, maxsplit=1)[0], None, re.split(r"[:：]", line, maxsplit=1)[1]
                title = title.strip()
                try:
                    idx = int(str(pageno).strip()) - 1
                except ValueError:
                    idx = i - 1
            else:
                title, idx = line, i - 1
            if not (0 <= idx < total):
                raise RuntimeError("「%s」指到第 %d 页，但这份 PDF 只有 %d 页" % (title, idx + 1, total))
            items.append((title, idx))
        with pdf.open_outline() as oc:
            oc.root.clear()
            for title, idx in items:
                oc.root.append(pj.OutlineItem(title, idx))
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_书签.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_crop(path, *, margin=None, box=None, out=None, root: str | None = None) -> str:
    """**裁页面（不删内容）**：`margin` 是四周各裁掉多少 pt；或直接给 `box="x1,y1,x2,y2"`（pt）。

    改的是 CropBox——内容还在，只是看不见；要真删得走「栅格化」。"""
    if margin is None and not box:
        raise RuntimeError("要么给 margin（四周裁多少 pt），要么给 box=x1,y1,x2,y2")
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        for page in pdf.pages:
            x0, y0, w, h = _page_box(page)
            if box:
                try:
                    a, b, c, d = [float(x.strip()) for x in str(box).replace("，", ",").split(",")]
                except ValueError:
                    raise RuntimeError("box 要写成 x1,y1,x2,y2 四个数（现在是 %s）" % box)
            else:
                m = float(margin)
                a, b, c, d = x0 + m, y0 + m, x0 + w - m, y0 + h - m
            if c - a < 20 or d - b < 20:
                raise RuntimeError("裁完只剩 %.0f×%.0f pt 了，太小——检查一下 margin/box" % (c - a, d - b))
            page.obj[pj.Name.CropBox] = pj.Array([a, b, c, d])
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_裁剪.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_resize_page(path, *, paper="a4", orientation="portrait", out=None, root: str | None = None) -> str:
    """**改纸面尺寸**：内容等比缩放着放进新纸型（不改内容，只换纸张）。"""
    q = in_path(path, root)
    src = pj.open(str(q))
    pw, ph = _paper(paper, orientation)
    outpdf = pj.Pdf.new()
    try:
        for i, page in enumerate(src.pages):
            x0, y0, w, h = _page_box(page)
            newp = outpdf.add_blank_page(page_size=(pw, ph))
            s, tx, ty = _fit_matrix(w, h, 0, 0, pw, ph)
            name = "FmR%d" % i
            _add_form(newp, outpdf, name, page.as_form_xobject())
            _draw(outpdf, newp, ("q %.4f 0 0 %.4f %.4f %.4f cm /%s Do Q\n" % (s, s, tx - x0 * s, ty - y0 * s, name)).encode())
    finally:
        src.close()
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%s.pdf" % (q.stem, str(paper).lower()))
    return save_pdf(outpdf, _avoid_clobber(target, [path]), root)


def pdf_set_info(path, *, title=None, author=None, subject=None, keywords=None,
                 out=None, root: str | None = None) -> str:
    """改**文档信息**（标题/作者/主题/关键词）。空着的字段不动；给空串就是清掉那一项。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        fields = {"Title": title, "Author": author, "Subject": subject, "Keywords": keywords}
        hit = 0
        for key, val in fields.items():
            if val is None:
                continue
            if val == "":
                if _nm(key) in pdf.docinfo:
                    del pdf.docinfo[_nm(key)]
                hit += 1
            else:
                pdf.docinfo[_nm(key)] = str(val)
                hit += 1
        if hit == 0:
            raise RuntimeError("什么也没改（四个字段都是空的）")
        with pdf.open_metadata() as meta:
            if title is not None:
                meta["dc:title"] = str(title)
            if author is not None:
                meta["dc:creator"] = [str(author)]
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_信息.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_remove_metadata(path, *, out=None, root: str | None = None) -> str:
    """**抹掉文档信息**（作者/标题/软件名、以及 XMP）——对外发之前那一步。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        removed = 0
        for key in list(pdf.docinfo.keys()):
            del pdf.docinfo[key]
            removed += 1
        if pj.Name.Metadata in pdf.Root:
            del pdf.Root[pj.Name.Metadata]
            removed += 1
        if removed == 0:
            raise RuntimeError("这份 PDF 里本来就没有文档信息")
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_无信息.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


_FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\simsun.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def _cjk_font(size: int):
    """找一只系统 CJK 字体（Windows 上一定有；找不到就返回 None，调用方降级成英文提示）。"""
    from PIL import ImageFont

    for p in _FONT_CANDIDATES:
        if pathlib.Path(p).is_file():
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                continue
    return None


# 文字位图的**超采样倍率**（2026-10-04 修「文本很虚」）：
# 以前按 `size` 个**像素**渲染、再按 1px = 1pt 贴上去，也就是**72dpi**——屏幕上一放大、
# 或者拿去打印（300dpi）就明显发虚。4 倍 = 288dpi，正常观看与打印都够清晰。
#
# ⚠️ 光抬倍率会把文件撑大，所以两处**必须配套**：同一段文字只渲一次、只嵌**一份** XObject，
# 多页共用（见 `pdf_header_footer` / `pdf_watermark`）。原来那两个函数是**逐页**渲图、
# 逐页嵌一份，页数一多文件就爆——抬倍率之前先把这件事修掉。
_TEXT_DPI_SCALE = 4


def _render_text_png(text: str, *, size: float, color=(0.4, 0.4, 0.4),
                     dpi_scale: int = _TEXT_DPI_SCALE):
    """把一段（可能是中文的）文字渲成**按 dpi_scale 超采样**的透明 PNG。

    返回的是 PIL 图；它的**逻辑尺寸**（贴到页面上的 pt 值）= `im.width / dpi_scale`。"""
    from PIL import Image, ImageDraw

    font = _cjk_font(max(1, int(round(float(size) * dpi_scale))))
    if font is None:
        raise RuntimeError("系统里找不到中文字体，写不了中文（数字/英文可以用另一支）")
    probe = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    b = probe.textbbox((0, 0), text, font=font)
    pad = 4 * dpi_scale
    tw, th = max(1, b[2] - b[0]), max(1, b[3] - b[1])
    im = Image.new("RGBA", (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
    ImageDraw.Draw(im).text((pad - b[0], pad - b[1]), text, font=font,
                            fill=(int(color[0] * 255), int(color[1] * 255), int(color[2] * 255), 255))
    return im


def _stamp_image(pdf, page, im, xo, *, at: str = "bottom-center", name: str = "HF",
                 dpi_scale: int = _TEXT_DPI_SCALE) -> None:
    """把一份**已经做好的**位图（连同它的 XObject）贴到页面上。

    `im` 的像素尺寸是按 `dpi_scale` 超采样过的，所以**贴上去的 pt 尺寸要除回来**——
    少这一步就是"图缩小了 4 倍"（反过来就是这次要修的那种糊）。
    XObject 由调用方复用：多页共用同一份，不再逐页嵌。"""
    x0, y0, w, h = _page_box(page)
    lw, lh = im.width / float(dpi_scale), im.height / float(dpi_scale)
    if at == "top-left":
        tx, ty = x0 + 28, y0 + h - lh - 24
    elif at == "top-center":
        tx, ty = x0 + (w - lw) / 2.0, y0 + h - lh - 24
    else:
        tx, ty = x0 + (w - lw) / 2.0, y0 + 20
    _add_form(page, pdf, name, xo)
    _draw(pdf, page, ("q %.2f 0 0 %.2f %.2f %.2f cm /%s Do Q\n"
                      % (lw, lh, tx, ty, name)).encode())


def _image_xobject(pdf, im, *, alpha=True):
    """PIL 图 → PDF 的 Image XObject。**带 alpha 的一定要拆 SMask**，不拆就是黑底。"""
    import zlib

    from PIL import Image

    im = im.convert("RGBA") if alpha else im.convert("RGB")
    w, h = im.size
    smask = None
    if alpha:
        # 有 alpha：底图要先合到白底上（PDF 的 RGB 通道不带透明度），再把 alpha 单独存成灰度蒙版
        base = Image.new("RGB", (w, h), (255, 255, 255))
        base.paste(im, mask=im.getchannel("A"))
        a = im.getchannel("A")
        smask = pj.Stream(pdf, zlib.compress(a.tobytes()))
        smask.Type = pj.Name.XObject
        smask.Subtype = pj.Name.Image
        smask.Width, smask.Height = w, h
        smask.ColorSpace = pj.Name.DeviceGray
        smask.BitsPerComponent = 8
        smask.Filter = pj.Name.FlateDecode
    else:
        base = im
    obj = pj.Stream(pdf, zlib.compress(base.tobytes()))
    obj.Type = pj.Name.XObject
    obj.Subtype = pj.Name.Image
    obj.Width, obj.Height = w, h
    obj.ColorSpace = pj.Name.DeviceRGB
    obj.BitsPerComponent = 8
    obj.Filter = pj.Name.FlateDecode
    if smask is not None:
        obj.SMask = smask
    return obj


def pdf_watermark(path, *, text=None, image=None, opacity=0.15, angle=45, size=48,
                  out=None, root: str | None = None) -> str:
    """**加水印**：一篇文字（斜着铺在中间）或一张图（居中）。

    文字走「PIL 渲一张透明 PNG → 当 Image XObject 贴上去」——pikepdf 写不了中文矢量字
    （要自己手搓 CID 字体子集），所以这条只能走位图。

    ⚠️ 两条与**清晰度 / 体积**有关的规矩（2026-10-04 修「文本很虚」）：
      1. 文字那张位图按 `_TEXT_DPI_SCALE` **超采样**再缩回去贴——以前 1px = 1pt（72dpi），
         放大与打印都发虚；
      2. XObject **只嵌一份**，所有页引用同一份流（原来是逐页 `_image_xobject`，
         等于把同一张图在每页各存一遍——100 页的文档白白多 100 份）。"""
    if not text and not image:
        raise RuntimeError("要么给 text（水印文字），要么给 image（水印图片路径）")
    q = in_path(path, root)
    if image:
        from PIL import Image

        mark = Image.open(str(in_path(image, root))).convert("RGBA")
        if opacity and float(opacity) < 1:
            a = mark.getchannel("A").point(lambda v: int(v * float(opacity)))
            mark.putalpha(a)
    else:
        from PIL import Image, ImageDraw

        k = _TEXT_DPI_SCALE
        font = _cjk_font(max(1, int(round(float(size or 48) * k))))
        if font is None:
            raise RuntimeError("系统里找不到中文字体，写不了文字水印（可以改用水印图片）")
        probe = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
        box = probe.textbbox((0, 0), str(text), font=font)
        tw, th = max(1, box[2] - box[0]), max(1, box[3] - box[1])
        pad = int(max(tw, th) * 0.6) + 20 * k
        canvas = Image.new("RGBA", (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
        ImageDraw.Draw(canvas).text((pad - box[0], pad - box[1]), str(text), font=font,
                                    fill=(128, 128, 128, int(255 * float(opacity or 0.15))))
        mark = canvas.rotate(float(angle or 0), expand=True, resample=Image.BICUBIC)
    pdf = pj.open(str(q))
    try:
        # 文字那支超采样过，尺寸要除回去；图片那支是用户自己的分辨率，原样
        scale_back = 1 if image else _TEXT_DPI_SCALE
        lw, lh = mark.width / float(scale_back), mark.height / float(scale_back)
        xo = _image_xobject(pdf, mark)  # ← 只建一次，多页共用
        for i, page in enumerate(pdf.pages):
            x0, y0, w, h = _page_box(page)
            s = min(w * 0.75 / lw, h * 0.75 / lh)
            dw, dh = lw * s, lh * s
            name = "Mark%d" % i
            res = page.obj.get(pj.Name.Resources)
            if res is None:
                res = pdf.make_indirect(pj.Dictionary())
                page.obj[pj.Name.Resources] = res
            xobjs = res.get(pj.Name.XObject)
            if xobjs is None:
                xobjs = pdf.make_indirect(pj.Dictionary())
                res[pj.Name.XObject] = xobjs
            xobjs[_nm(name)] = xo
            tx = x0 + (w - dw) / 2.0
            ty = y0 + (h - dh) / 2.0
            _draw(pdf, page, ("q %.4f 0 0 %.4f %.4f %.4f cm /%s Do Q\n" % (dw, dh, tx, ty, name)).encode())
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_水印.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_page_numbers(path, *, pos="bottom-center", start=1, size=10, style="n",
                     out=None, root: str | None = None) -> str:
    """**加页码**。`pos` = bottom-center / bottom-right / bottom-left / top-center / top-right / top-left；
    `style` = `n`（只有数字）/ `n/N`（带总页数）/ `- n -`。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        total = len(pdf.pages)
        # 页码只有数字与斜杠，用 base14 的 Helvetica 就够——不必嵌字体
        for i, page in enumerate(pdf.pages):
            x0, y0, w, h = _page_box(page)
            txt = {"n": "%d" % (i + int(start)),
                   "n/N": "%d / %d" % (i + int(start), total),
                   "- n -": "- %d -" % (i + int(start))}.get(str(style))
            if txt is None:
                raise RuntimeError("style 只能是 n / n/N / - n -（现在是 %s）" % style)
            fs = float(size or 10)
            tw = len(txt) * fs * 0.5
            vert, horiz = str(pos).split("-") if "-" in str(pos) else ("bottom", "center")
            ty = (y0 + fs * 0.9) if vert == "bottom" else (y0 + h - fs * 1.6)
            if horiz == "left":
                tx = x0 + fs
            elif horiz == "right":
                tx = x0 + w - tw - fs
            else:
                tx = x0 + (w - tw) / 2.0
            _add_font(page, pdf, "PN", "Helvetica")
            _draw(pdf, page, ("q BT /PN %.1f Tf 0.25 g %.2f %.2f Td (%s) Tj ET Q\n"
                         % (fs, tx, ty, txt)).encode())
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_页码.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def _add_font(page, pdf, name, base_font):
    res = page.obj.get(pj.Name.Resources)
    if res is None:
        res = pdf.make_indirect(pj.Dictionary())
        page.obj[pj.Name.Resources] = res
    fonts = res.get(pj.Name.Font)
    if fonts is None:
        fonts = pdf.make_indirect(pj.Dictionary())
        res[pj.Name.Font] = fonts
    if _nm(name) not in fonts:
        fonts[_nm(name)] = pdf.make_indirect(pj.Dictionary(
            Type=pj.Name.Font, Subtype=pj.Name.Type1, BaseFont=_nm(base_font),
            Encoding=pj.Name.WinAnsiEncoding))


def pdf_overlay(path, *, stamp=None, under=False, out=None, root: str | None = None) -> str:
    """**盖章 / 信纸**：把 `stamp` 那份 PDF 的**第一页**叠到这份的每一页上（等比铺满）。

    `under=True` 就垫在下面（信纸背景用它）。"""
    if not stamp:
        raise RuntimeError("要给盖上去的那份 PDF（stamp=路径）")
    q = in_path(path, root)
    sq = in_path(stamp, root)
    pdf = pj.open(str(q))
    mark = pj.open(str(sq))
    try:
        if len(mark.pages) == 0:
            raise RuntimeError("盖的那份 PDF 一页都没有")
        form = mark.pages[0].as_form_xobject()
        for i, page in enumerate(pdf.pages):
            x0, y0, w, h = _page_box(page)
            name = "Stamp%d" % i
            _add_form(page, pdf, name, form)
            body = ("q %.4f 0 0 %.4f %.4f %.4f cm /%s Do Q\n"
                    % (w, h, x0, y0, name)).encode()
            # 垫在下面 = 插在原有内容**之前**（信纸不会盖住正文）
            page.contents_add(pj.Stream(pdf, body), prepend=bool(under))
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_盖章.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path, stamp]), root)
    finally:
        pdf.close()
        mark.close()


def pdf_flatten(path, *, out=None, root: str | None = None) -> str:
    """**扁平化**：把表单域与批注的当前外观**画进页面**，然后去掉可交互的那层。

    填完的表单对外发之前用——之后谁也改不了、也不会因为缺字体显示成空白。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        flat = 0
        for page in pdf.pages:
            annots = page.obj.get(pj.Name.Annots)
            if not annots:
                continue
            for a in list(annots):
                ap = a.get(pj.Name.AP)
                if ap is None or pj.Name.N not in ap:
                    continue
                rect = [float(v) for v in a.get(pj.Name.Rect, [0, 0, 0, 0])]
                form = ap[pj.Name.N]
                bbox = [float(v) for v in form.get(pj.Name.BBox, [0, 0, 1, 1])]
                bw, bh = max(bbox[2] - bbox[0], 1e-6), max(bbox[3] - bbox[1], 1e-6)
                rw, rh = rect[2] - rect[0], rect[3] - rect[1]
                sx, sy = rw / bw, rh / bh
                name = "Flat%d_%d" % (id(page) % 1000, flat)
                _add_form(page, pdf, name, form)
                _draw(pdf, page, ("q %.4f 0 0 %.4f %.4f %.4f cm /%s Do Q\n"
                             % (sx, sy, rect[0] - bbox[0] * sx, rect[1] - bbox[1] * sy, name)).encode())
                flat += 1
            del page.obj[pj.Name.Annots]
        if pj.Name.AcroForm in pdf.Root:
            del pdf.Root[pj.Name.AcroForm]
        if flat == 0:
            raise RuntimeError("这份 PDF 里没有可扁平化的表单域或批注")
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_扁平化.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_rasterize(path, *, dpi=150, fmt="png", out=None, root: str | None = None) -> str:
    """**栅格化**：每页渲染成图片再装回 PDF。去矢量、去交互、去字体依赖，代价是不能再选字。"""
    import pypdfium2 as pdfium

    q = in_path(path, root)
    scale = float(dpi or 150) / 72.0
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_栅格化.pdf" % q.stem)
    dst = _avoid_clobber(target, [path])
    with Scratch("rast") as sc:
        doc = pdfium.PdfDocument(str(q))
        try:
            from PIL import Image  # noqa: F401  （PIL 的 save 由 to_pil() 带出来）

            imgs = []
            for i in range(len(doc)):
                pil = doc[i].render(scale=scale).to_pil().convert("RGB")
                p = sc.file("p%04d.%s" % (i, "jpg" if fmt == "jpg" else "png"))
                pil.save(str(p), quality=85)
                imgs.append(str(p))
        finally:
            doc.close()
        # ⚠️ 中间件在 Scratch 里（root 之外），所以这一趟**不传 root**——这些图是本函数刚写出来的，
        #    不是用户给的路径。最终产物仍落在源文件旁边（那已在 root 内）。
        return images_to_pdf(imgs, out=str(dst), root=None)


def pdf_web_optimize(path, *, out=None, root: str | None = None) -> str:
    """**网页优化**：线性化（首屏先到）+ 对象流 + 流压缩——浏览器里翻页更快，观感不变。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_web.pdf" % q.stem)
        dst = out_path(_avoid_clobber(target, [path]), root)
        pdf.save(str(dst), linearize=True, compress_streams=True,
                 object_stream_mode=pj.ObjectStreamMode.generate)
        return str(dst)
    finally:
        pdf.close()


def pdf_repair(path, *, out=None, root: str | None = None) -> str:
    """**修复**：按容错模式重读一遍再另存（qpdf 的恢复重建）。损坏不严重的大多能救回来。"""
    q = in_path(path, root)
    try:
        pdf = pj.open(str(q), attempt_recovery=True)
    except Exception as e:                                    # noqa: BLE001
        raise RuntimeError("这份 PDF 伤得太重，恢复模式也读不开：%s" % str(e)[:120])
    try:
        # 先试着**不带**恢复模式读一次：读得开就说明本来就没坏
        try:
            ok = pj.open(str(q))
            ok.close()
            raise RuntimeError("这份 PDF 本来是好的（不需要修复）")
        except pj.PdfError:
            pass
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_修复.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_extract_images(path, *, min_side=64, out_dir=None, root: str | None = None) -> list:
    """把 PDF 里**内嵌的图片**抠出来（小于 `min_side` 像素的小图标跳过）。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    base = _default_dir(q, out_dir)
    outs = []
    seen = set()
    try:
        for pno, page in enumerate(pdf.pages, start=1):
            res = page.obj.get(pj.Name.Resources)
            xobjs = res.get(pj.Name.XObject) if res is not None else None
            if not xobjs:
                continue
            for key in list(xobjs.keys()):
                obj = xobjs[key]
                if obj.get(pj.Name.Subtype) != pj.Name.Image:
                    continue
                try:
                    raw = pj.PdfImage(obj).as_pil_image()
                except Exception:                              # noqa: BLE001
                    continue
                if max(raw.size) < int(min_side):
                    continue
                digest = "%s_%s_%s" % (raw.size, raw.mode, abs(hash(raw.tobytes()[:4096])))
                if digest in seen:
                    continue
                seen.add(digest)
                ext = ".png" if (raw.mode in ("RGBA", "LA", "P") or "A" in raw.mode) else ".jpg"
                target = base / ("%s_p%02d_%02d%s" % (q.stem, pno, len(outs) + 1, ext))
                dst = out_path(_avoid_clobber(target, [path]), root)
                raw.save(str(dst))
                outs.append(str(dst))
        if not outs:
            raise RuntimeError("这份 PDF 里没有内嵌图片（或者都小于 %d 像素）" % min_side)
        _cap_outputs(len(outs), "这次提取")
        return outs
    finally:
        pdf.close()


def pdf_search(path, *, text=None, ignore_case=True, out=None, root: str | None = None) -> dict:
    """**搜文本**：逐页统计命中的次数并给出上下文片段（扫描件没有文本层，搜不到）。"""
    if not text:
        raise RuntimeError("要给要搜的内容（text=…）")
    from pypdf import PdfReader

    q = in_path(path, root)
    reader = PdfReader(str(q))
    flags = re.I if ignore_case else 0
    pat = re.compile(re.escape(str(text)), flags)
    hits = []
    for i, page in enumerate(reader.pages, start=1):
        body = (page.extract_text() or "")
        matches = list(pat.finditer(body))
        if matches:
            first = matches[0]
            snippet = re.sub(r"\s+", " ", body[max(0, first.start() - 30):first.end() + 30]).strip()
            hits.append({"page": i, "count": len(matches), "snippet": snippet})
    return {"query": str(text), "pages": len(reader.pages),
            "total": sum(h["count"] for h in hits), "hits": hits}


def pdf_compare(left, right, *, out=None, root: str | None = None) -> str:
    """**两份 PDF 对比**：逐页比文本、比尺寸，产出一张差异表（xlsx）。"""
    from pypdf import PdfReader
    import pandas as pd

    ql = in_path(left, root)
    qr = in_path(right, root)
    rl, rr = PdfReader(str(ql)), PdfReader(str(qr))
    rows = []
    for i in range(max(len(rl.pages), len(rr.pages))):
        lt = re.sub(r"\s+", " ", (rl.pages[i].extract_text() or "")) if i < len(rl.pages) else None
        rt = re.sub(r"\s+", " ", (rr.pages[i].extract_text() or "")) if i < len(rr.pages) else None
        if lt is None:
            rows.append({"页": i + 1, "差异": "右表多这一页", "左": "", "右": rt[:120]})
        elif rt is None:
            rows.append({"页": i + 1, "差异": "左表多这一页", "左": lt[:120], "右": ""})
        elif lt != rt:
            rows.append({"页": i + 1, "差异": "文字不同", "左": lt[:120], "右": rt[:120]})
    if not rows:
        raise RuntimeError("两份 PDF 的文本层逐页一样（没有差异）")
    target = ql.parent / ("%s_对比.xlsx" % ql.stem)
    return _write_table(pd.DataFrame(rows), _avoid_clobber(target, [left, right]), root, sheet_name="对比")


def pdf_set_viewer_prefs(path, *, layout="SinglePage", mode="UseNone", out=None,
                         root: str | None = None) -> str:
    """**阅读器偏好**：打开时怎么排（单页/连续/双栏）与显示什么（书签/缩略图/全屏）。"""
    ok_layout = ("SinglePage", "OneColumn", "TwoColumnLeft", "TwoColumnRight", "TwoPageLeft", "TwoPageRight")
    ok_mode = ("UseNone", "UseOutlines", "UseThumbs", "FullScreen")
    if layout not in ok_layout:
        raise RuntimeError("layout 只能是 %s" % "、".join(ok_layout))
    if mode not in ok_mode:
        raise RuntimeError("mode 只能是 %s" % "、".join(ok_mode))
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        pdf.Root[pj.Name.PageLayout] = _nm(layout)
        pdf.Root[pj.Name.PageMode] = _nm(mode)
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_偏好.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


# ---------------------------------------------------------------------------
# OCR —— **统一走随包的 RapidOCR**（PaddleOCR PP-OCRv3 的 ONNX 版，纯 CPU、离线）
#
# 原来这里有一套 **Windows 自带引擎**（`Windows.Media.Ocr` + `win_ocr.ps1`，零体积）：
# 它省体积，代价是**只能 Windows**、依赖系统装了对应语言包、还要 PowerShell 5.1
# （pwsh 7 载不了 WinRT 类型），另有两处真机踩过的坑（WinRT 只收反斜杠路径；
# PS 5.1 读 .ps1 默认不是 UTF-8，带中文注释会串码到解析失败）。
# 2026-10-03 用户口径：**不再用自带那套，全切 RapidOCR** —— 引擎与「扫描件转 Word」
# 同一套，随包 176 MB 已经在包里了（大头是 opencv 113 MB + onnxruntime 46 MB，
# 模型本身才 14 MB），再挂一条系统链是两套要各自维护。
#
# ⚠️ 代价说清楚：RapidOCR 这份模型是**中英**的（PP-OCRv3），
#    原来 Windows 那套能跟着系统语言包认别的语种 —— 所以 `lang` 参数与
#    「这台机器装了哪些 OCR 语言」那个 op 一并去掉了。
# ---------------------------------------------------------------------------

_CJK = "㐀-䶿一-鿿豈-﫿　-〿＀-￯"


def _is_cjk(ch: str) -> bool:
    return bool(ch) and re.match(r"[%s]" % _CJK, ch) is not None


def _join_piece(prev: str, cur: str) -> str:
    """同一视觉行里两个碎片之间补不补空格：西文补、中日韩不补。

    ⚠️ 不补的话 `line one` + `line two` 会粘成 `line oneline two`；反过来给中日韩补，
    就成了「这 是 一 行」那种（Windows 那套正是逐字加空格，所以老代码里有个 `_join_cjk`
    反着删空格 —— 换引擎后不需要了）。
    """
    if not prev or not cur:
        return cur
    if prev[-1].isspace() or cur[0].isspace() or _is_cjk(prev[-1]) or _is_cjk(cur[0]):
        return cur
    return " " + cur


def _rapid_lines(engine, pil) -> list:
    """一整张图 → 文本行（先上后下、同一行内再左到右）。"""
    import numpy as np

    res, _elapse = engine(np.asarray(pil))
    rows = []
    for item in (res or []):
        box, text = item[0], str(item[1])
        if not text.strip():
            continue
        xs = [float(p[0]) for p in box]
        ys = [float(p[1]) for p in box]
        rows.append((text.strip(), (min(xs), min(ys), max(xs), max(ys))))

    # ⚠️ 排序**不能直接按 `(y0, x0)`**：OCR 把一行拆成几个框时各框 y0 会差几像素，
    #    按 y 优先排会把**同一行里的词序**打乱（真机判据里读到过
    #    「BOLD LINE HERE」→「HERE LINE BOLD」，词都对、顺序反，很迷惑）。
    #    先把竖向重叠、中心靠近的框收成**一个视觉行**，行内再按 x 排。
    rows.sort(key=lambda r: (r[1][1], r[1][0]))
    lines = []
    for row in rows:
        if lines:
            prev = lines[-1][-1][1]
            ch = min(prev[3] - prev[1], row[1][3] - row[1][1])
            dc = abs((prev[1] + prev[3]) / 2.0 - (row[1][1] + row[1][3]) / 2.0)
            ov = min(prev[3], row[1][3]) - max(prev[1], row[1][1])
            if ov > 0 and dc <= 0.35 * ch:
                lines[-1].append(row)
                continue
        lines.append([row])

    out = []
    for grp in lines:
        acc = ""
        for text, _b in sorted(grp, key=lambda r: r[1][0]):
            acc += _join_piece(acc, text)
        if acc.strip():
            out.append(acc)
    return out


def image_ocr(path, *, out=None, root: str | None = None) -> str:
    """**图片 → 文本**（OCR）。产物是一份 .txt，一行一条识别结果。

    引擎与「扫描件转 Word」是**同一套**（随包的 RapidOCR）；原来那套「图比引擎上限大就
    先缩一份临时件」的绕行也一并去掉了 —— 那是 WinRT `MaxImageDimension` 的硬限制，
    RapidOCR 自己会按模型输入尺寸缩放，不用我们在外面缩。"""
    from PIL import Image
    from rapidocr_onnxruntime import RapidOCR

    q = in_path(path, root)
    with Image.open(str(q)) as im:
        lines = _rapid_lines(RapidOCR(), im.convert("RGB"))
    if not lines:
        raise RuntimeError("这张图里没认出字（换一张更清楚的）")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_识别.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return str(dst)


def pdf_ocr(path, *, pages=None, dpi=200, out=None, root: str | None = None) -> str:
    """**PDF → 文本（OCR）**：逐页栅格化再认，页与页之间加一行 `--- 第 N 页 ---`。

    给**扫描件**用；有文本层的 PDF 走「PDF 转文本」那支（免费、逐字准确、快得多）。
    引擎与「扫描件转 Word」同一套（随包的 RapidOCR）。

    ⚠️ 栅格图**直接喂给引擎**，不再逐页落临时 PNG —— 那是给 `win_ocr.ps1`（只吃文件路径）
    传参用的，换引擎后没必要，顺带省掉一趟磁盘往返。"""
    import pypdfium2 as pdfium
    from rapidocr_onnxruntime import RapidOCR

    q = in_path(path, root)
    doc = pdfium.PdfDocument(str(q))
    chunks = []
    try:
        picks = parse_pages(pages, len(doc), "pages")
        if len(picks) > 200:
            raise RuntimeError("一次最多认 200 页（现在选了 %d 页）" % len(picks))
        engine = RapidOCR()
        scale = float(dpi or 200) / 72.0
        for i in picks:
            bitmap = doc[i].render(scale=scale)
            try:
                pil = bitmap.to_pil().convert("RGB")
            finally:
                bitmap.close()
            lines = _rapid_lines(engine, pil)
            chunks.append("--- 第 %d 页 ---\n%s" % (i + 1, "\n".join(lines) if lines else "（这一页没认出字）"))
    finally:
        doc.close()
    if not any("没认出字" not in c for c in chunks):
        raise RuntimeError("这份 PDF 一页都没认出字（扫描件太糊，或这份本来就该走「PDF 转文本」）")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_识别.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text("\n\n".join(chunks) + "\n", encoding="utf-8")
    return str(dst)


# ---------------------------------------------------------------------------
# 生成类：**没有输入文件**（二维码 / 密码 / 造数据）
#
# 与别族的差别只有一个：没有源文件，所以「产出落哪」得由**调用方给**（`out_dir`）。
# UI 那边定了规矩：选了项目就落进项目目录（并登记回项目树），没选就落进数据根下的
# 「工具箱产出」。这几个 op 一律不接 `path`。
# ---------------------------------------------------------------------------

def qr_code(*, text=None, size=512, ec="m", border=2, out=None, out_dir=None,
            root: str | None = None) -> str:
    """**二维码**：一段文字/网址 → 一张 PNG。

    `ec` 是**纠错级别**（l/m/q/h）：越高越耐污损，格子也越密。`size` 是大概的边长（像素）。"""
    try:
        import segno
    except ImportError:                                        # pragma: no cover
        raise RuntimeError("随包运行时里没有二维码库（segno）——按依赖清单重装一次")
    content = str(text or "").strip()
    if not content:
        raise RuntimeError("要给二维码的内容（text=…）")
    level = str(ec or "m").lower()
    if level not in ("l", "m", "q", "h"):
        raise RuntimeError("纠错级别只能是 l / m / q / h（现在是 %s）" % ec)
    px = int(size or 512)
    if px < 64 or px > 4096:
        raise RuntimeError("边长要在 64…4096 像素之间（现在是 %s）" % size)
    pad = max(0, int(border if border is not None else 2))
    qr = segno.make(content, error=level)
    # 让成品大概落在 size 像素上：边长 = (格子数 + 两侧留白) × 每格像素
    modules = qr.symbol_size(border=pad)[0]
    scale = max(1, px // max(modules, 1))
    base = pathlib.Path(str(out_dir)) if out_dir else pathlib.Path(tempfile.gettempdir())
    target = pathlib.Path(str(out)) if out else base / ("二维码_%s.png" % _safe_name(content[:16], "码"))
    dst = out_path(target, root)
    qr.save(str(dst), scale=scale, border=pad)
    return str(dst)


def gen_password(*, length=16, count=5, upper=True, lower=True, digits=True, symbols=False,
                 out=None, out_dir=None, root: str | None = None) -> str:
    """**随机密码**：一行一条写进 .txt。

    用 `secrets`（密码学随机）而不是 `random`；勾了几类字符就**保证每类至少出现一个**
    —— 很多站点的口令规则就是这么要求的。"""
    import secrets
    import string

    n = int(length or 0)
    k = int(count or 0)
    if n < 4 or n > 128:
        raise RuntimeError("长度要在 4…128 之间（现在是 %s）" % length)
    if k < 1 or k > 500:
        raise RuntimeError("一次生成 1…500 条（现在是 %s）" % count)
    pools = []
    if upper:
        pools.append(string.ascii_uppercase)
    if lower:
        pools.append(string.ascii_lowercase)
    if digits:
        pools.append(string.digits)
    if symbols:
        pools.append("!@#$%^&*()-_=+[]{};:,.?")
    if not pools:
        raise RuntimeError("至少勾一种字符（大写 / 小写 / 数字 / 符号）")
    alphabet = "".join(pools)
    rows = []
    for _ in range(k):
        chars = [secrets.choice(p) for p in pools]              # 每类先各来一个
        chars += [secrets.choice(alphabet) for _ in range(max(0, n - len(chars)))]
        secrets.SystemRandom().shuffle(chars)
        rows.append("".join(chars[:n]))
    base = pathlib.Path(str(out_dir)) if out_dir else pathlib.Path(tempfile.gettempdir())
    target = pathlib.Path(str(out)) if out else base / ("密码_%d条.txt" % k)
    dst = out_path(target, root)
    dst.write_text("\n".join(rows) + "\n", encoding="utf-8")
    return str(dst)


def gen_mock_data(*, rows=50, columns=None, out=None, out_dir=None, root: str | None = None) -> str:
    """**造一份测试数据**（不用先有模板）：`columns` 写列名，认得出类型的就按类型造。

    认得出：姓名 / 手机 / 邮箱 / 身份证 / 日期 / 城市 / 公司；其余列造「列名_序号」。"""
    import datetime as _dt
    import random

    import pandas as pd

    names = [x.strip() for x in re.split(r"[,，]", str(columns or "")) if x.strip()]
    if not names:
        raise RuntimeError("要给列名（columns=姓名,电话,邮箱…）")
    if len(names) > 64:
        raise RuntimeError("列太多了（%d 列，上限 64）" % len(names))
    n = int(rows or 0)
    if n < 1 or n > 100000:
        raise RuntimeError("行数要在 1…100000 之间（现在是 %s）" % rows)
    outdf = pd.DataFrame()
    for label in names:
        low = label.lower()
        if any(k in low for k in ("姓名", "name", "名字")):
            pool = _MOCK_POOLS["name"][1]
            outdf[label] = [random.choice(pool) for _ in range(n)]
        elif any(k in low for k in ("手机", "电话", "phone", "tel")):
            # ⚠️ 池子里存的是**三位前缀**（138/139…），别再多切一刀——切了就成 10 位的假号码
            outdf[label] = ["%s%08d" % (random.choice(_MOCK_POOLS["phone"][1]), random.randint(0, 99999999))
                            for _ in range(n)]
        elif any(k in low for k in ("邮箱", "email", "mail")):
            outdf[label] = ["user%03d@example.com" % i for i in range(1, n + 1)]
        elif any(k in low for k in ("身份证", "idcard", "id_card")):
            outdf[label] = ["11010119900101%04d" % random.randint(0, 9999) for _ in range(n)]
        elif any(k in low for k in ("日期", "时间", "date", "time")):
            base_d = _dt.date(2026, 1, 1)
            outdf[label] = [(base_d + _dt.timedelta(days=random.randint(0, 364))).isoformat() for _ in range(n)]
        elif any(k in low for k in ("城市", "city", "地区")):
            pool = _MOCK_POOLS["city"][1]
            outdf[label] = [random.choice(pool) for _ in range(n)]
        elif any(k in low for k in ("公司", "单位", "company")):
            pool = _MOCK_POOLS["company"][1]
            outdf[label] = [random.choice(pool) for _ in range(n)]
        elif any(k in low for k in ("金额", "数量", "价格", "amount", "price", "qty")):
            outdf[label] = [round(random.uniform(1, 10000), 2) for _ in range(n)]
        else:
            outdf[label] = ["%s_%d" % (label, i) for i in range(1, n + 1)]
    base = pathlib.Path(str(out_dir)) if out_dir else pathlib.Path(tempfile.gettempdir())
    target = pathlib.Path(str(out)) if out else base / ("测试数据_%d行.xlsx" % n)
    return _write_table(outdf, target, root, sheet_name="测试数据")


# ---------------------------------------------------------------------------
# Word：查找替换 / 提取 / 批量改格式 / 页眉页脚 / 水印 / 对比
#
# 走 python-docx（MIT，已在包里）。**不重排版**：只改用户点名要改的东西，
# 其余原样留着——office 这东西，动得越多越容易把版式搞乱。
#
# 三条贯穿的规矩：
#   ① 遍历要**段落 + 表格单元格**都走到（表格里的字也是字，只改正文是最常见的漏）；
#   ② 改 run 的文本时**保留 run 的格式**（run 是格式的最小单位，合并 run 会把加粗/字号弄丢）；
#   ③ 产物永远是新文件，源文件一个字节不动。
# ---------------------------------------------------------------------------

def _docx_open(path, root=None):
    import docx

    q = in_path(path, root)
    if q.suffix.lower().lstrip(".") not in ("docx", "docm"):
        raise RuntimeError("这一支只吃 .docx（旧格式 .doc 先「转为 docx」）：%s" % q.name)
    return q, docx.Document(str(q))


def _docx_paras(doc):
    """正文段落 + 所有表格单元格里的段落（顺序：正文，然后各表）。"""
    for p in doc.paragraphs:
        yield p
    for t in doc.tables:
        for row in t.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    yield p
                for t2 in cell.tables:
                    for row2 in t2.rows:
                        for cell2 in row2.cells:
                            for p2 in cell2.paragraphs:
                                yield p2


def _docx_save(q, doc, sources, root, suffix=".docx"):
    target = pathlib.Path(str(q)).parent / ("%s%s" % (pathlib.Path(str(q)).stem, suffix))
    dst = out_path(_avoid_clobber(target, sources), root)
    doc.save(str(dst))
    return str(dst)


def docx_find_replace(path, *, find=None, replace="", regex=False, whole_word=False,
                      out=None, root: str | None = None) -> str:
    """**查找替换**：正文与表格一起换；`regex=True` 时 `find` 当正则（支持 `\\1` 反向引用）。

    换的时候**保留原来那段文字的格式**（加粗/字号/颜色都跟着走）。"""
    if not find:
        raise RuntimeError("要给要找的内容（find=…）")
    q, doc = _docx_open(path, root)
    pat = re.compile(str(find) if not whole_word else r"\b(?:%s)\b" % find) if regex else None
    hit = 0

    def sub(text: str) -> str:
        nonlocal hit
        if pat is not None:
            new = pat.sub(str(replace), text)
        else:
            new = text.replace(str(find), str(replace))
        if new != text:
            hit += 1
        return new

    for p in _docx_paras(doc):
        for run in p.runs:                      # 逐 run 换，格式才不会丢
            if run.text:
                run.text = sub(run.text)
    if hit == 0:
        raise RuntimeError("没找到「%s」（正文和表格里都没有）" % find)
    return _docx_save(q, doc, [path], root)


def docx_extract_images(path, *, min_side=32, out_dir=None, root: str | None = None) -> list:
    """把文档里**嵌的图片**都抠出来（按原后缀落盘，太小的图标跳过）。"""
    import zipfile

    from PIL import Image

    q = in_path(path, root)
    base = _default_dir(q, out_dir)
    outs = []
    with zipfile.ZipFile(str(q)) as z:
        media = sorted(n for n in z.namelist() if n.startswith("word/media/") and not n.endswith("/"))
        if not media:
            raise RuntimeError("这份文档里没有图片")
        _cap_outputs(len(media), "这次提取")
        for i, name in enumerate(media, start=1):
            ext = pathlib.Path(name).suffix or ".bin"
            target = base / ("%s_图%02d%s" % (q.stem, i, ext))
            dst = out_path(_avoid_clobber(target, [path]), root)
            dst.write_bytes(z.read(name))
            try:
                with Image.open(str(dst)) as im:
                    if max(im.size) < int(min_side):
                        dst.unlink(missing_ok=True)
                        continue
            except Exception:                                  # noqa: BLE001
                pass
            outs.append(str(dst))
    if not outs:
        raise RuntimeError("这份文档里没有像样的图片（都小于 %d 像素）" % min_side)
    return outs


def docx_to_text(path, *, keep_empty_lines=False, out=None, root: str | None = None) -> str:
    """**Word → 纯文本**（正文 + 表格，表格按 `单元格 | 单元格` 摊平）。"""
    q, doc = _docx_open(path, root)
    lines = []
    for block in doc.element.body.iterchildren():
        tag = block.tag.split("}")[-1]
        if tag == "p":
            from docx.text.paragraph import Paragraph

            t = (Paragraph(block, doc).text or "").rstrip()
            if t or keep_empty_lines:
                lines.append(t)
        elif tag == "tbl":
            tb = next((x for x in doc.tables if x._tbl is block), None)
            if tb is not None:
                for row in tb.rows:
                    lines.append(" | ".join((c.text or "").strip().replace("\n", " ") for c in row.cells))
                lines.append("")
    body = "\n".join(lines).strip("\n")
    if not body.strip():
        raise RuntimeError("这份文档是空的（正文和表格都没有文字）")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text(body + "\n", encoding="utf-8")
    return str(dst)


def docx_to_markdown(path, *, out=None, root: str | None = None) -> str:
    """**Word → Markdown**：标题级别、列表、加粗斜体、表格都带上。"""
    q, doc = _docx_open(path, root)
    out_lines = []
    for block in doc.element.body.iterchildren():
        tag = block.tag.split("}")[-1]
        if tag == "p":
            from docx.text.paragraph import Paragraph

            p = Paragraph(block, doc)
            text = _docx_runs_md(p)
            if not text.strip():
                out_lines.append("")
                continue
            style = (p.style.name or "").lower()
            m = re.match(r"heading (\d)", style)
            if m:
                out_lines.append("#" * min(6, int(m.group(1))) + " " + text)
            elif "list" in style or (p._p.pPr is not None and p._p.pPr.numPr is not None):
                out_lines.append("- " + text)
            else:
                out_lines.append(text)
            out_lines.append("")
        elif tag == "tbl":
            tb = next((x for x in doc.tables if x._tbl is block), None)
            if tb is None:
                continue
            rows = [[(c.text or "").strip().replace("\n", " ").replace("|", "\\|") for c in r.cells] for r in tb.rows]
            if rows:
                out_lines.append("| " + " | ".join(rows[0]) + " |")
                out_lines.append("| " + " | ".join("---" for _ in rows[0]) + " |")
                for r in rows[1:]:
                    out_lines.append("| " + " | ".join(r) + " |")
                out_lines.append("")
    body = "\n".join(out_lines).strip("\n")
    if not body:
        raise RuntimeError("这份文档是空的（解不出内容）")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.md" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text(body + "\n", encoding="utf-8")
    return str(dst)


def _docx_runs_md(p) -> str:
    """把一段的 run 拼成 markdown（只认加粗/斜体/等宽这三样最常用的）。"""
    out = []
    for r in p.runs:
        t = r.text
        if not t:
            continue
        if r.bold and r.italic:
            t = "***%s***" % t
        elif r.bold:
            t = "**%s**" % t
        elif r.italic:
            t = "*%s*" % t
        out.append(t)
    return "".join(out)


def docx_to_html(path, *, out=None, root: str | None = None) -> str:
    """**Word → HTML**：一个能直接打开的单文件（标题、段落、表格、加粗斜体）。"""
    import html as _h

    q, doc = _docx_open(path, root)
    parts = []
    for block in doc.element.body.iterchildren():
        tag = block.tag.split("}")[-1]
        if tag == "p":
            from docx.text.paragraph import Paragraph

            p = Paragraph(block, doc)
            text = _docx_runs_html(p)
            if not text.strip():
                continue
            m = re.match(r"heading (\d)", (p.style.name or "").lower())
            parts.append("<h%d>%s</h%d>" % (min(6, int(m.group(1))), text, min(6, int(m.group(1)))) if m
                         else "<p>%s</p>" % text)
        elif tag == "tbl":
            tb = next((x for x in doc.tables if x._tbl is block), None)
            if tb is None:
                continue
            rows = "".join("<tr>%s</tr>" % "".join("<td>%s</td>" % _h.escape((c.text or "").strip())
                                                   for c in r.cells) for r in tb.rows)
            parts.append("<table border=1 cellspacing=0 cellpadding=4>%s</table>" % rows)
    doc_html = ("<!doctype html>\n<html lang=\"zh\">\n<head>\n<meta charset=\"utf-8\">\n<title>%s</title>\n"
                "<style>body{font-family:system-ui,Segoe UI,Microsoft YaHei;line-height:1.7;max-width:820px;"
                "margin:32px auto;padding:0 16px}table{border-collapse:collapse;margin:12px 0}</style>\n</head>\n"
                "<body>\n%s\n</body>\n</html>\n" % (_h.escape(q.stem), "\n".join(parts)))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.html" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text(doc_html, encoding="utf-8")
    return str(dst)


def _docx_runs_html(p) -> str:
    import html as _h

    out = []
    for r in p.runs:
        t = _h.escape(r.text)
        if not t:
            continue
        if r.bold:
            t = "<strong>%s</strong>" % t
        if r.italic:
            t = "<em>%s</em>" % t
        out.append(t)
    return "".join(out)


def docx_extract_tables(path, *, out=None, root: str | None = None) -> str:
    """把文档里的**表格逐张导成 Excel**（一张表一个 sheet，表名 `表1`、`表2`…）。"""
    import pandas as pd

    q, doc = _docx_open(path, root)
    if not doc.tables:
        raise RuntimeError("这份文档里没有表格")
    sheets = {}
    for i, t in enumerate(doc.tables, start=1):
        rows = [[(c.text or "").strip().replace("\n", " ") for c in r.cells] for r in t.rows]
        if not rows:
            continue
        head, body = rows[0], rows[1:]
        sheets["表%d" % i] = pd.DataFrame(body, columns=head) if body else pd.DataFrame(columns=head)
    if not sheets:
        raise RuntimeError("表格都是空的")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_表格.xlsx" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    with pd.ExcelWriter(str(dst), engine="openpyxl") as w:
        for name, df in sheets.items():
            df.to_excel(w, index=False, sheet_name=_safe_name(name, "表"))
    return str(dst)


def docx_set_format(path, *, font=None, size=None, line_spacing=None, first_indent=None,
                    align=None, out=None, root: str | None = None) -> str:
    """**批量改格式**：字体 / 字号 / 行距 / 首行缩进（字符） / 对齐。只给要改的那几项。"""
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Pt

    q, doc = _docx_open(path, root)
    if not any(x is not None for x in (font, size, line_spacing, first_indent, align)):
        raise RuntimeError("至少要给一样要改的（字体 / 字号 / 行距 / 首行缩进 / 对齐）")
    aligns = {"left": WD_ALIGN_PARAGRAPH.LEFT, "center": WD_ALIGN_PARAGRAPH.CENTER,
              "right": WD_ALIGN_PARAGRAPH.RIGHT, "justify": WD_ALIGN_PARAGRAPH.JUSTIFY}
    if align and align not in aligns:
        raise RuntimeError("align 只能是 left / center / right / justify")
    changed = 0
    for p in _docx_paras(doc):
        if not (p.text or "").strip():
            continue
        if line_spacing is not None:
            p.paragraph_format.line_spacing = float(line_spacing)
        if first_indent is not None:
            p.paragraph_format.first_line_indent = Pt(float(first_indent) * (float(size or 12)))
        if align:
            p.alignment = aligns[align]
        for r in p.runs:
            if font:
                r.font.name = str(font)
            if size is not None:
                r.font.size = Pt(float(size))
        changed += 1
    if changed == 0:
        raise RuntimeError("这份文档里没有可改的段落")
    return _docx_save(q, doc, [path], root)


_CJK_RANGE = "㐀-鿿豈-﫿　-〿＀-￯"
_PUNCT_PAIRS = [("，", ","), ("。", "."), ("、", ","), ("；", ";"), ("：", ":"), ("？", "?"), ("！", "!"),
                ("（", "("), ("）", ")"), ("“", "\""), ("”", "\""), ("‘", "'"), ("’", "'"), ("《", "<"), ("》", ">")]


def docx_fix_punctuation(path, *, direction="to-cn", out=None, root: str | None = None) -> str:
    """**中英标点互换**：`to-cn` 把中文句子里的英文标点换成中文标点（反之用 `to-en`）。

    只在**中文旁边**换——`GongWeiDaZi, Inc.` 里的逗号不该变成「，」。"""
    q, doc = _docx_open(path, root)
    if direction not in ("to-cn", "to-en"):
        raise RuntimeError("direction 只能是 to-cn 或 to-en")
    # ⚠️ `_PUNCT_PAIRS` 存的是（中文, 英文）；to-cn = 英文→中文，所以取反的那一份。
    #    **反查要「先到先得」**：`，` 与 `、` 都映到英文逗号，直接 dict 推导会让后者
    #    覆盖前者 → 所有逗号都变成顿号（真踩过）。所以保留先出现的那一个。
    if direction == "to-cn":
        table: dict = {}
        for cn, en in _PUNCT_PAIRS:
            table.setdefault(en, cn)
    else:
        table = {cn: en for cn, en in _PUNCT_PAIRS}
    # 逐字符判上下文：**不用正则**——英文标点里 `(` `)` `<` 这些都要转义，
    # 绕一遍转义不如直接看前后两个字符（也就这一步需要上下文）。
    def is_cjk(ch: str) -> bool:
        return bool(ch) and bool(re.match(r"[%s]" % _CJK_RANGE, ch))

    def fix_line(t: str) -> str:
        chars = list(t)
        for i, ch in enumerate(chars):
            want = table.get(ch)
            if want is None:
                continue
            prev = chars[i - 1] if i else ""
            nxt = chars[i + 1] if i + 1 < len(chars) else ""
            if is_cjk(prev) or is_cjk(nxt):        # 贴着中文才算中文语境
                chars[i] = want
                # 转成中文标点后，紧跟的那**一个空格**也该吃掉（「文字， 用」→「文字，用」）——
                # 这是中文排版的规矩，也是这类工具最容易被挑的观感问题
                if direction == "to-cn" and nxt == " " and i + 2 < len(chars) and is_cjk(chars[i + 2]):
                    chars[i + 1] = ""
        return "".join(chars)

    hit = 0
    for p in _docx_paras(doc):
        full = "".join(r.text for r in p.runs)
        if not full:
            continue
        fixed = fix_line(full)
        if fixed != full:
            hit += 1
            # 逐 run 重排：把整段的新文本按原 run 长度切开，格式不丢
            pos = 0
            for r in p.runs:
                n = len(r.text)
                r.text = fixed[pos:pos + n]
                pos += n
            if pos < len(fixed) and p.runs:
                p.runs[-1].text += fixed[pos:]
    if hit == 0:
        raise RuntimeError("没有需要改的标点（这一档没找到中文语境里的英文标点）")
    return _docx_save(q, doc, [path], root)


def docx_clean_text(path, *, drop_empty=True, collapse_spaces=True, strip_soft_breaks=True,
                    out=None, root: str | None = None) -> str:
    """**清理正文**：删空段 / 连续空格合一 / 删软回车（手动换行）。**不动表格**。"""
    q, doc = _docx_open(path, root)
    hit = 0
    for p in list(doc.paragraphs):
        if strip_soft_breaks:
            for r in p.runs:
                if "\v" in r.text or "\x0b" in r.text:
                    r.text = r.text.replace("\v", "").replace("\x0b", "")
                    hit += 1
        if collapse_spaces:
            for r in p.runs:
                new = re.sub(r"[ \t]{2,}", " ", r.text)
                if new != r.text:
                    r.text = new
                    hit += 1
        if drop_empty and not (p.text or "").strip():
            p._element.getparent().remove(p._element)
            hit += 1
    if hit == 0:
        raise RuntimeError("正文本来就干净（没有空段、连续空格或软回车）")
    return _docx_save(q, doc, [path], root)


def docx_strip_hyperlinks(path, *, out=None, root: str | None = None) -> str:
    """**去超链接**：把链接变成普通文字（发给别人时不留可点的外链）。"""
    q, doc = _docx_open(path, root)
    hit = 0
    for p in _docx_paras(doc):
        for link in list(p._p.findall(".//" + _W + "hyperlink")):
            text = "".join(t.text or "" for t in link.iter(_W + "t"))
            link.getparent().replace(link, _docx_make_run(text))
            hit += 1
    if hit == 0:
        raise RuntimeError("这份文档里没有超链接")
    return _docx_save(q, doc, [path], root)


def _docx_make_run(text):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    run = OxmlElement("w:r")
    t = OxmlElement("w:t")
    t.text = text
    t.set(qn("xml:space"), "preserve")
    run.append(t)
    return run


def docx_page_setup(path, *, paper="a4", orientation="portrait", margin=2.54,
                    out=None, root: str | None = None) -> str:
    """**页面设置**：纸型 / 方向 / 四周页边距（厘米，缺省 2.54 = Word 的「普通」）。"""
    from docx.enum.section import WD_ORIENT
    from docx.shared import Cm

    sizes = {"a4": (21.0, 29.7), "a3": (29.7, 42.0), "a5": (14.8, 21.0), "letter": (21.59, 27.94)}
    key = str(paper or "a4").lower()
    if key not in sizes:
        raise RuntimeError("纸型只能是 %s（现在是 %s）" % ("、".join(sizes), paper))
    if str(orientation).startswith(("land", "横")):
        w, h = sizes[key][1], sizes[key][0]
        orient = WD_ORIENT.LANDSCAPE
    else:
        w, h = sizes[key]
        orient = WD_ORIENT.PORTRAIT
    m = float(margin if margin is not None else 2.54)
    if m < 0 or m > 10:
        raise RuntimeError("页边距要在 0…10 厘米之间（现在是 %s）" % margin)
    q, doc = _docx_open(path, root)
    for s in doc.sections:
        s.orientation = orient
        s.page_width, s.page_height = Cm(w), Cm(h)
        s.left_margin = s.right_margin = s.top_margin = s.bottom_margin = Cm(m)
    return _docx_save(q, doc, [path], root)


def docx_header_footer(path, *, header=None, footer=None, page_numbers=False,
                       out=None, root: str | None = None) -> str:
    """**页眉 / 页脚 / 页码**：`page_numbers=True` 时在页脚右侧插一个自动页码域。

    ⚠️ 页码是**域**（`PAGE`），Word 里打开会自动算；我们这里只负责把域写进去。"""
    if header is None and footer is None and not page_numbers:
        raise RuntimeError("至少要给页眉、页脚或页码里的一样")
    q, doc = _docx_open(path, root)
    for s in doc.sections:
        if header is not None:
            s.header.is_linked_to_previous = False
            p = s.header.paragraphs[0] if s.header.paragraphs else s.header.add_paragraph()
            p.text = str(header)
        if footer is not None:
            s.footer.is_linked_to_previous = False
            p = s.footer.paragraphs[0] if s.footer.paragraphs else s.footer.add_paragraph()
            p.text = str(footer)
        if page_numbers:
            s.footer.is_linked_to_previous = False
            p = s.footer.paragraphs[0] if s.footer.paragraphs else s.footer.add_paragraph()
            from docx.enum.text import WD_ALIGN_PARAGRAPH
            from docx.oxml import OxmlElement

            p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            run = p.add_run()
            fld = OxmlElement("w:fldSimple")
            fld.set(_W_QN("w:instr"), "PAGE")
            run._r.addnext(fld)
    return _docx_save(q, doc, [path], root)


def _W_QN(tag: str):
    from docx.oxml.ns import qn

    return qn(tag)


def _xml_escape(t: str) -> str:
    import xml.sax.saxutils as _x

    return _x.escape(t, {'"': "&quot;"})


def docx_watermark(path, *, text="内部资料", size=48, color="#c0c0c0", out=None,
                   root: str | None = None) -> str:
    """**加水印**：按 Word 自己的做法——往**页眉**里放一个 VML 文字水印（斜 45°、居中）。

    这样在 Word/WPS 里是「真水印」（打印和导出 PDF 都带着），不是一张贴图。"""
    from docx.oxml import parse_xml

    if not str(text or "").strip():
        raise RuntimeError("要给水印文字")
    q, doc = _docx_open(path, root)
    for s in doc.sections:
        s.header.is_linked_to_previous = False
        p = s.header.paragraphs[0] if s.header.paragraphs else s.header.add_paragraph()
        for old in p._p.findall(".//" + _W + "pict"):
            p._p.remove(old)
        run = p.add_run()
        # ⚠️ VML 的 `v:` 命名空间**不在 python-docx 的 nsmap 里**，`OxmlElement("v:shape")`
        #    会直接 KeyError: 'v'。得自己把两个命名空间写全，再 parse 成元素挂上去。
        xml = (
            '<w:pict xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
            ' xmlns:v="urn:schemas-microsoft-com:vml">'
            '<v:shape id="SPWatermark" type="#_x0000_t136" fillcolor="%s" stroked="f"'
            ' style="position:absolute;margin-left:0;margin-top:0;width:420pt;height:120pt;'
            'rotation:315;z-index:-251658752;mso-position-horizontal:center;'
            'mso-position-horizontal-relative:margin;mso-position-vertical:center;'
            'mso-position-vertical-relative:margin">'
            '<v:textpath style="font-family:&apos;Microsoft YaHei&apos;;font-size:%dpt" string="%s"/>'
            '</v:shape></w:pict>'
            % (color, int(size or 48), _xml_escape(str(text))))
        run._r.append(parse_xml(xml))
    return _docx_save(q, doc, [path], root)


def docx_set_props(path, *, title=None, author=None, subject=None, keywords=None,
                   out=None, root: str | None = None) -> str:
    """改**文档属性**（标题 / 作者 / 主题 / 关键词）。空着的字段不动。"""
    q, doc = _docx_open(path, root)
    cp = doc.core_properties
    hit = 0
    for attr, val in (("title", title), ("author", author), ("subject", subject), ("keywords", keywords)):
        if val is None:
            continue
        setattr(cp, attr, str(val))
        hit += 1
    if hit == 0:
        raise RuntimeError("什么也没改（四个字段都是空的）")
    return _docx_save(q, doc, [path], root)


def docx_info(path, *, root: str | None = None) -> dict:
    """文档概况：段落数 / 字数 / 表格数 / 图片数 / 页面设置 / 属性。**不产文件**。"""
    import zipfile

    q, doc = _docx_open(path, root)
    chars = sum(len(p.text or "") for p in _docx_paras(doc))
    with zipfile.ZipFile(str(q)) as z:
        images = len([n for n in z.namelist() if n.startswith("word/media/") and not n.endswith("/")])
    s = doc.sections[0] if doc.sections else None
    return {
        "file": q.name,
        "paragraphs": len(doc.paragraphs),
        "tables": len(doc.tables),
        "chars": chars,
        "images": images,
        "page": ("%.1f × %.1f cm" % (s.page_width.cm, s.page_height.cm)) if s and s.page_width else "—",
        "title": doc.core_properties.title or "",
        "author": doc.core_properties.author or "",
    }


def docx_compare(left, right, *, out=None, root: str | None = None) -> str:
    """**两份 Word 对比**：逐段比文字，产出差异表（xlsx）。"""
    import pandas as pd

    ql, dl = _docx_open(left, root)
    qr, dr = _docx_open(right, root)
    lps = [(p.text or "").strip() for p in _docx_paras(dl)]
    rps = [(p.text or "").strip() for p in _docx_paras(dr)]
    rows = []
    for i in range(max(len(lps), len(rps))):
        a = lps[i] if i < len(lps) else None
        b = rps[i] if i < len(rps) else None
        if a == b:
            continue
        if a is None:
            rows.append({"段落": i + 1, "差异": "右文多这一段", "左": "", "右": b[:200]})
        elif b is None:
            rows.append({"段落": i + 1, "差异": "左文多这一段", "左": a[:200], "右": ""})
        else:
            rows.append({"段落": i + 1, "差异": "文字不同", "左": a[:200], "右": b[:200]})
    if not rows:
        raise RuntimeError("两份文档逐段一样（没有差异）")
    target = ql.parent / ("%s_对比.xlsx" % ql.stem)
    return _write_table(pd.DataFrame(rows), _avoid_clobber(target, [left, right]), root, sheet_name="对比")


def docx_swap_images(path, *, image=None, out=None, root: str | None = None) -> str:
    """**批量换图**：把文档里**所有图片**换成给定的一张（换 logo、换二维码这类活）。

    做法是**直接替换包里的图片字节**——所有引用处一次全换，版面尺寸保持不变
    （所以新图最好和旧图比例接近，否则会被拉伸）。"""
    import zipfile

    if not image:
        raise RuntimeError("要给新图片的路径（image=…）")
    q = in_path(path, root)
    # 同上：槽位喂错时别把 zipfile 的英文原话甩给用户
    if q.suffix.lower() not in (".docx", ".docm"):
        raise RuntimeError("这一支只吃 .docx（现在是 %s）" % q.suffix)
    nu = in_path(image, root)
    new_bytes = nu.read_bytes()
    with zipfile.ZipFile(str(q)) as z:
        names = [n for n in z.namelist() if n.startswith("word/media/") and not n.endswith("/")]
        if not names:
            raise RuntimeError("这份文档里没有图片")
        items = {n: z.read(n) for n in z.namelist()}
    for n in names:
        items[n] = new_bytes
    target = q.parent / ("%s_换图.docx" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    with zipfile.ZipFile(str(dst), "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in items.items():
            z.writestr(n, data)
    return str(dst)


def docx_add_image(path, *, image=None, width_cm=4.0, at="end", out=None, root: str | None = None) -> str:
    """**插入图片**（签名、印章、二维码）：默认贴到文末，`at="start"` 贴到开头。

    `width_cm` 是**宽**（厘米），高度按比例。"""
    from docx.shared import Cm

    if not image:
        raise RuntimeError("要给图片路径（image=…）")
    q, doc = _docx_open(path, root)
    im = in_path(image, root)
    para = doc.paragraphs[0] if (at == "start" and doc.paragraphs) else doc.add_paragraph()
    if at == "start":
        para.insert_paragraph_before().add_run().add_picture(str(im), width=Cm(float(width_cm or 4.0)))
    else:
        para.add_run().add_picture(str(im), width=Cm(float(width_cm or 4.0)))
    return _docx_save(q, doc, [path], root)


# ---------------------------------------------------------------------------
# Word：批注与保护（第三批）
#
# 这两件都要**动包里的 XML**（批注部件、settings.xml），python-docx 对这两处没有建模，
# 所以走 zip 层：整包读进内存 → 只换要换的部件 → 整包写出去，其余部件原样带过。
#
# ⚠️ **不用 ElementTree 重写**：它会把 `mc:Ignorable="w14 wp14"` 这类前缀声明吃掉
#    （根元素上没声明的前缀一律丢），Word 打开就报「文件已损坏」。这里只对几个
#    **唯一的元素名**做定点手术，其余一个字节都不碰。
# ---------------------------------------------------------------------------

def _zip_parts(q: pathlib.Path) -> dict:
    """整包读进内存（`{部件名: 字节}`）。"""
    import zipfile

    with zipfile.ZipFile(str(q)) as z:
        return {n: z.read(n) for n in z.namelist()}


def _zip_write(dst: pathlib.Path, items: dict) -> None:
    import zipfile

    with zipfile.ZipFile(str(dst), "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in items.items():
            z.writestr(n, data)


def _xml_text(raw) -> str:
    """剥掉标签取纯文字（`<w:t>` / `<a:t>` 里的字都在），实体还原、空白压平。"""
    s = raw.decode("utf-8", "surrogateescape") if isinstance(raw, (bytes, bytearray)) else str(raw)
    s = re.sub(r"<[^>]+>", "", s)
    s = (s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"')
          .replace("&apos;", "'").replace("&amp;", "&"))
    return re.sub(r"\s+", " ", s).strip()


def _attr(attrs: str, name: str, default: str = "") -> str:
    """从一个标签的属性串里取属性值（属性名带 `w:` / `p:` 前缀的照写）。"""
    m = re.search(r'\b%s="([^"]*)"' % re.escape(name), attrs or "")
    return m.group(1) if m else default


def _filter_elements(data: bytes, tag: str, keep) -> bytes:
    """过滤**没有子元素**的那类标签（`Relationship` / `Override`）——整段标签匹配，别处不动。"""
    s = data.decode("utf-8", "surrogateescape")
    parts = re.split(r"(<%s\b[^>]*/>)" % tag, s)
    s = "".join(p for i, p in enumerate(parts) if (i % 2 == 0 or keep(p)))
    return s.encode("utf-8", "surrogateescape")


def _rel_kind(tag: str) -> str:
    """关系类型一律是 `…/relationships/xxx`，比尾巴就行（前面那串命名空间是固定的）。"""
    return _attr(tag, "Type").rsplit("/", 1)[-1]


def _drop_relationship(data: bytes, kinds) -> bytes:
    return _filter_elements(data, "Relationship", lambda t: _rel_kind(t) not in kinds)


def _drop_content_type(data: bytes, needles) -> bytes:
    """按部件名删 `[Content_Types].xml` 里的 Override（`needles` 是不分大小写的片段）。"""
    def keep(tag: str) -> bool:
        p = _attr(tag, "PartName").lower()
        return not any(n.lower() in p for n in needles)

    return _filter_elements(data, "Override", keep)


def _docx_comment_anchor(doc_xml: str, cid: str) -> str:
    """批注anchor：正文里 `commentRangeStart` 到 `commentRangeEnd` 之间那段就是「被批的原文」。"""
    if not cid:
        return ""
    m = re.search(r'<w:commentRangeStart\b[^>]*w:id="%s"[^>]*/>' % re.escape(cid), doc_xml)
    if not m:
        return ""
    e = re.search(r'<w:commentRangeEnd\b[^>]*w:id="%s"[^>]*/>' % re.escape(cid), doc_xml)
    if not e or e.start() < m.end():
        return ""
    return _xml_text(doc_xml[m.end():e.start()])


def _strip_comment_marks(raw: bytes) -> bytes:
    """去掉正文里的批注锚点：两个范围标记 + 那个只装 `commentReference` 的 run。"""
    s = raw.decode("utf-8", "surrogateescape")
    s = re.sub(r"<w:commentRangeStart\b[^>]*/>", "", s)
    s = re.sub(r"<w:commentRangeEnd\b[^>]*/>", "", s)
    s = re.sub(r"<w:r>(?:(?!</w:r>).)*?<w:commentReference\b[^>]*/>(?:(?!</w:r>).)*?</w:r>", "", s, flags=re.S)
    return s.encode("utf-8", "surrogateescape")


def _docx_check(q: pathlib.Path) -> None:
    if q.suffix.lower() not in (".docx", ".docm"):
        raise RuntimeError("这一支只吃 .docx（旧格式 .doc 先「转为 docx」）：%s" % q.suffix)


def docx_comments(path, *, action="read", out=None, root: str | None = None):
    """**Word 批注**：`read` 把批注列出来（谁、什么时候、批的哪句、写了什么；**不产文件**）；
    `remove` 把所有批注连同正文里的锚点一起清掉（**正文一个字不动**）。"""
    q = in_path(path, root)
    _docx_check(q)
    items = _zip_parts(q)
    if "word/comments.xml" not in items:
        raise RuntimeError("这份文档里没有批注")

    if action == "read":
        doc_xml = items.get("word/document.xml", b"").decode("utf-8", "surrogateescape")
        com_xml = items["word/comments.xml"].decode("utf-8", "surrogateescape")
        found = {}
        for m in re.finditer(r"<w:comment\b([^>]*)>(.*?)</w:comment>", com_xml, re.S):
            attrs, body = m.group(1), m.group(2)
            who = _attr(attrs, "w:author") or "（没署名）"
            when = (_attr(attrs, "w:date") or "")[:10]
            anchor = _docx_comment_anchor(doc_xml, _attr(attrs, "w:id"))
            text = _xml_text(body)[:160]
            label = ("%s %s" % (who, when)).strip()
            found["%d. %s" % (len(found) + 1, label)] = (
                "原文：%s ｜ %s" % (anchor[:60], text) if anchor else text)
        if not found:
            raise RuntimeError("这份文档有批注部件，但一条批注都没有")
        return {"file": q.name, "count": len(found), "comments": found}

    if action == "remove":
        kept = {}
        for n, data in items.items():
            low = n.lower()
            # 批注本体那一族部件整个丢掉（comments / commentsExtended / commentsIds / commentsExtensible）
            if low.startswith("word/comments") and low.endswith(".xml"):
                continue
            if low == "[content_types].xml":
                data = _drop_content_type(data, ("/word/comments",))
            elif low.endswith(".rels"):
                data = _drop_relationship(
                    data, ("comments", "commentsExtended", "commentsIds", "commentsExtensible"))
            elif low.startswith("word/") and low.endswith(".xml"):
                data = _strip_comment_marks(data)
            kept[n] = data
        target = q.parent / ("%s_清批注%s" % (q.stem, q.suffix))
        dst = out_path(_avoid_clobber(target, [path]), root)
        _zip_write(dst, kept)
        return str(dst)

    raise RuntimeError("action 只能是 read 或 remove（现在是 %s）" % action)


_DOCX_PROTECT_MODES = ("readOnly", "comments", "trackedChanges")

# `w:documentProtection` 在 CT_Settings 里的位置是**定死的**：它必须排在下面这些元素**前面**。
# Word 对 settings.xml 的次序较真，插错位置会说「文件已损坏」——所以按表插，
# 不图省事直接贴在 `</w:settings>` 之前。（表按 schema 里 documentProtection 之后的顺序抄。）
_SETTINGS_AFTER = (
    "autoFormatOverride", "styleLockTheme", "styleLockQFSet", "defaultTabStop", "autoHyphenation",
    "consecutiveHyphenLimit", "hyphenationZone", "doNotHyphenateCaps", "showEnvelope", "summaryLength",
    "clickAndTypeStyle", "defaultTableStyle", "evenAndOddHeaders", "bookFoldRevPrinting",
    "bookFoldPrinting", "bookFoldPrintingSheets", "drawingGridHorizontalSpacing",
    "drawingGridVerticalSpacing", "displayHorizontalDrawingGridEvery", "displayVerticalDrawingGridEvery",
    "doNotUseMarginsForDrawingGridOrigin", "drawingGridHorizontalOrigin", "drawingGridVerticalOrigin",
    "doNotShadeFormData", "noPunctuationKerning", "characterSpacingControl", "printTwoOnOne",
    "strictFirstAndLastChars", "noLineBreaksAfter", "noLineBreaksBefore", "savePreviewPicture",
    "doNotValidateAgainstSchema", "saveInvalidXml", "ignoreMixedContent", "alwaysShowPlaceholderText",
    "doNotDemarcateInvalidXml", "saveXmlDataOnly", "useXSLTWhenSaving", "saveThroughXslt",
    "showXMLTags", "alwaysMergeEmptyNamespace", "updateFields", "hdrShapeDefaults", "footnotePr",
    "endnotePr", "compat", "docVars", "rsids", "mathPr", "uiCompat97To2003", "attachedSchema",
    "themeFontLang", "clrSchemeMapping", "doNotIncludeSubdocsInStats", "doNotAutoCompressPictures",
    "forceUpgrade", "captions", "readModeInkLockDown", "smartTagType", "schemaLibrary",
    "shapeDefaults", "doNotEmbedSmartTags", "decimalSymbol", "listSeparator",
)

# 两处都是**空元素**，但写法有两种（`<…/>` 与 `<…></…>`），两种都要认
_DOC_PROTECT_RE = re.compile(r"<w:documentProtection\b[^>]*(?:/>|>\s*</w:documentProtection>)")
_WRITE_PROTECT_RE = re.compile(r"<w:writeProtection\b[^>]*(?:/>|>\s*</w:writeProtection>)")


def docx_protect(path, *, mode="readOnly", out=None, root: str | None = None) -> str:
    """**限制编辑**：`readOnly` 只读 / `comments` 只许批注 / `trackedChanges` 只许修订。

    ⚠️ **不设口令**，拿到文件的人点「停止保护」就能解开——这一层是**防误改**，不是加密。
    真要「打不开」，那是 PDF「加密」那一支的事（Office 文件级加密这一层不做）。"""
    if mode not in _DOCX_PROTECT_MODES:
        raise RuntimeError("mode 只能是 %s（现在是 %s）" % ("、".join(_DOCX_PROTECT_MODES), mode))
    q = in_path(path, root)
    _docx_check(q)
    items = _zip_parts(q)
    raw = items.get("word/settings.xml")
    if raw is None:
        raise RuntimeError("这份文档里没有 settings.xml，加不了限制编辑")
    tag = '<w:documentProtection w:edit="%s" w:enforcement="1"/>' % mode
    s = raw.decode("utf-8", "surrogateescape")
    old = _DOC_PROTECT_RE.search(s)
    if old:                                            # 已经有限制：替换，不叠加
        s = s[:old.start()] + tag + s[old.end():]
    else:
        at = None
        for name in _SETTINGS_AFTER:
            m = re.search(r"<w:%s[ />]" % name, s)
            if m:
                at = m.start()
                break
        s = (s[:at] + tag + s[at:]) if at is not None else s.replace("</w:settings>", tag + "</w:settings>", 1)
    if "<w:documentProtection" not in s:
        raise RuntimeError("settings.xml 的结构看不懂（大概不是 Word 写的），加不了限制编辑")
    items["word/settings.xml"] = s.encode("utf-8", "surrogateescape")
    target = q.parent / ("%s_限制编辑%s" % (q.stem, q.suffix))
    dst = out_path(_avoid_clobber(target, [path]), root)
    _zip_write(dst, items)
    return str(dst)


def docx_unprotect(path, *, out=None, root: str | None = None) -> str:
    """**撤掉限制**：「限制编辑」与「建议只读」两样一起拿掉。

    ⚠️ **口令忘了也能撤**——这两样本来就只是防误改，不是加密。"""
    q = in_path(path, root)
    _docx_check(q)
    items = _zip_parts(q)
    raw = items.get("word/settings.xml")
    if raw is None:
        raise RuntimeError("这份文档没有加保护")
    s = raw.decode("utf-8", "surrogateescape")
    s2 = _WRITE_PROTECT_RE.sub("", _DOC_PROTECT_RE.sub("", s))
    if s2 == s:
        raise RuntimeError("这份文档没有加保护")
    items["word/settings.xml"] = s2.encode("utf-8", "surrogateescape")
    target = q.parent / ("%s_解除保护%s" % (q.stem, q.suffix))
    dst = out_path(_avoid_clobber(target, [path]), root)
    _zip_write(dst, items)
    return str(dst)


# ---------------------------------------------------------------------------
# PPT：提取 / 批量改字 / 瘦身 / 版式
#
# 走 python-pptx（MIT，已在包里）。**不重排版**：只动点名要动的地方。
#
# 三条与 Word 那边同源的规矩（PPT 还多一条）：
#   ① 文字在**形状、表格、组合、备注**四处，遍历要都走到；
#   ② 逐 run 改文本，别把字号/颜色弄丢；
#   ③ 换图片字节时**后缀要兼容**（JPEG 换了 PNG 的字节，PowerPoint 会打不开那张图）；
#   ④ PPT 的媒体是**每页各自引用**的，所以「换 logo」只能替换**包里的字节**——
#      这也是为什么底下 `pptx_compress_images` 走的是同一条路。
# ---------------------------------------------------------------------------

def _pptx_open(path, root=None):
    from pptx import Presentation

    q = in_path(path, root)
    if q.suffix.lower().lstrip(".") != "pptx":
        raise RuntimeError("这一支只吃 .pptx（旧格式 .ppt 先「转为 pptx」）：%s" % q.name)
    return q, Presentation(str(q))


def _pptx_frames(prs, *, with_notes=True):
    """所有能装字的 text_frame（形状 + 表格单元格 + 组合里的形状 + 备注页）。"""
    def walk(shapes):
        for sh in shapes:
            if sh.shape_type == 6 or getattr(sh, "shapes", None) is not None:   # 组合
                yield from walk(sh.shapes)
                continue
            if sh.has_text_frame:
                yield sh.text_frame
            if getattr(sh, "has_table", False) and sh.has_table:
                for row in sh.table.rows:
                    for cell in row.cells:
                        yield cell.text_frame

    for slide in prs.slides:
        yield from walk(slide.shapes)
        if with_notes and slide.has_notes_slide:
            tf = slide.notes_slide.notes_text_frame
            if tf is not None:
                yield tf


def _pptx_save(q, prs, sources, root, suffix=".pptx"):
    target = pathlib.Path(str(q)).parent / ("%s%s" % (pathlib.Path(str(q)).stem, suffix))
    dst = out_path(_avoid_clobber(target, sources), root)
    prs.save(str(dst))
    return str(dst)


def _pptx_media(q) -> list:
    import zipfile

    with zipfile.ZipFile(str(q)) as z:
        return sorted(n for n in z.namelist() if n.startswith("ppt/media/") and not n.endswith("/"))


def pptx_extract_images(path, *, min_side=32, out_dir=None, root: str | None = None) -> list:
    """把演示里**用到的图片**都抠出来（太小的图标跳过）。"""
    import zipfile

    from PIL import Image

    q = in_path(path, root)
    base = _default_dir(q, out_dir)
    outs = []
    with zipfile.ZipFile(str(q)) as z:
        media = _pptx_media(q)
        if not media:
            raise RuntimeError("这份演示里没有图片")
        _cap_outputs(len(media), "这次提取")
        for i, name in enumerate(media, start=1):
            ext = pathlib.Path(name).suffix or ".bin"
            target = base / ("%s_图%02d%s" % (q.stem, i, ext))
            dst = out_path(_avoid_clobber(target, [path]), root)
            dst.write_bytes(z.read(name))
            try:
                with Image.open(str(dst)) as im:
                    if max(im.size) < int(min_side):
                        dst.unlink(missing_ok=True)
                        continue
            except Exception:                                  # noqa: BLE001
                pass
            outs.append(str(dst))
    if not outs:
        raise RuntimeError("这份演示里没有像样的图片（都小于 %d 像素）" % min_side)
    return outs


def _pptx_slide_text(slide, *, with_notes=True) -> tuple:
    title = ""
    body = []
    for sh in slide.shapes:
        if sh.has_text_frame:
            t = (sh.text_frame.text or "").strip()
            if not t:
                continue
            if not title and getattr(sh, "is_placeholder", False) and sh.placeholder_format.idx == 0:
                title = t
            else:
                body.append(t)
    notes = ""
    if with_notes and slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
        notes = (slide.notes_slide.notes_text_frame.text or "").strip()
    return title, body, notes


def pptx_to_text(path, *, with_notes=True, out=None, root: str | None = None) -> str:
    """**PPT → 纯文本**：每页一段（标题、正文、可选备注）。"""
    q, prs = _pptx_open(path, root)
    parts = []
    for i, slide in enumerate(prs.slides, start=1):
        title, body, notes = _pptx_slide_text(slide, with_notes=with_notes)
        block = ["--- 第 %d 页 ---" % i]
        if title:
            block.append(title)
        block += body
        if notes:
            block.append("【备注】" + notes)
        parts.append("\n".join(block))
    body_text = "\n\n".join(parts).strip()
    if not body_text.replace("---", "").strip():
        raise RuntimeError("这份演示一页文字都没有（可能是纯图片的 PPT）")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text(body_text + "\n", encoding="utf-8")
    return str(dst)


def pptx_to_markdown(path, *, with_notes=True, out=None, root: str | None = None) -> str:
    """**PPT → Markdown**：一页一个二级标题，正文当要点。"""
    q, prs = _pptx_open(path, root)
    parts = []
    for i, slide in enumerate(prs.slides, start=1):
        title, body, notes = _pptx_slide_text(slide, with_notes=with_notes)
        parts.append("## %s" % (title or ("第 %d 页" % i)))
        for b in body:
            parts.append("- " + b.replace("\n", " "))
        if notes:
            parts.append("")
            parts.append("> 备注：" + notes.replace("\n", " "))
        parts.append("")
    body_text = "\n".join(parts).strip()
    if not body_text:
        raise RuntimeError("这份演示一页文字都没有")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.md" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text(body_text + "\n", encoding="utf-8")
    return str(dst)


def pptx_find_replace(path, *, find=None, replace="", regex=False, with_notes=True,
                      out=None, root: str | None = None) -> str:
    """**批量替换文字**（改公司名、日期这类活）：形状、表格、备注一起换；逐 run 改，格式不丢。"""
    if not find:
        raise RuntimeError("要给要找的内容（find=…）")
    q, prs = _pptx_open(path, root)
    pat = re.compile(str(find)) if regex else None
    hit = 0

    def sub(t: str) -> str:
        nonlocal hit
        if not t:
            return t
        new = pat.sub(str(replace), t) if pat else t.replace(str(find), str(replace))
        if new != t:
            hit += 1
        return new

    for tf in _pptx_frames(prs, with_notes=with_notes):
        for para in tf.paragraphs:
            for run in para.runs:
                run.text = sub(run.text)
    if hit == 0:
        raise RuntimeError("没找到「%s」（形状、表格、备注里都没有）" % find)
    return _pptx_save(q, prs, [path], root)


def pptx_set_font(path, *, font=None, size=None, out=None, root: str | None = None) -> str:
    """**批量换字体 / 字号**（整个演示的正文与表格）。只给要改的那几项。"""
    from pptx.util import Pt

    if not font and size is None:
        raise RuntimeError("至少要给字体或字号")
    q, prs = _pptx_open(path, root)
    hit = 0
    for tf in _pptx_frames(prs):
        for para in tf.paragraphs:
            for run in para.runs:
                if font:
                    run.font.name = str(font)
                # ⚠️ 字号 0 = 「不改」：界面上那个数字框默认就是 0，照发下来会真设成 0 号字
                if size is not None and float(size) > 0:
                    run.font.size = Pt(float(size))
                hit += 1
    if hit == 0:
        raise RuntimeError("这份演示里没有可改的文字")
    return _pptx_save(q, prs, [path], root)


def pptx_watermark(path, *, text="内部资料", size=28, color="#c0c0c0", opacity=35,
                   out=None, root: str | None = None) -> str:
    """**每页贴水印**：斜 45° 的灰字，盖在正中（在 PowerPoint 里就是普通文本框，可再改）。"""
    from pptx.dml.color import RGBColor
    from pptx.enum.text import PP_ALIGN
    from pptx.util import Emu, Pt

    if not str(text or "").strip():
        raise RuntimeError("要给水印文字")
    q, prs = _pptx_open(path, root)
    w, h = prs.slide_width, prs.slide_height
    col = RGBColor.from_string(str(color).lstrip("#").upper()[:6])
    for slide in prs.slides:
        box = slide.shapes.add_textbox(Emu(int(w * 0.1)), Emu(int(h * 0.42)), Emu(int(w * 0.8)), Emu(int(h * 0.16)))
        box.rotation = 315
        tf = box.text_frame
        tf.text = str(text)
        p = tf.paragraphs[0]
        p.alignment = PP_ALIGN.CENTER
        run = p.runs[0]
        run.font.size = Pt(float(size or 28))
        run.font.color.rgb = col
        run.font.bold = True
    return _pptx_save(q, prs, [path], root)


def pptx_page_numbers(path, *, start=1, size=12, out=None, root: str | None = None) -> str:
    """**加页码**：每页右下角一个文本框。"""
    from pptx.enum.text import PP_ALIGN
    from pptx.util import Emu, Pt

    q, prs = _pptx_open(path, root)
    w, h = prs.slide_width, prs.slide_height
    for i, slide in enumerate(prs.slides, start=int(start or 1)):
        box = slide.shapes.add_textbox(Emu(int(w * 0.86)), Emu(int(h * 0.92)), Emu(int(w * 0.1)), Emu(int(h * 0.05)))
        tf = box.text_frame
        tf.text = str(i)
        tf.paragraphs[0].alignment = PP_ALIGN.RIGHT
        tf.paragraphs[0].runs[0].font.size = Pt(float(size or 12))
    return _pptx_save(q, prs, [path], root)


def pptx_compress_images(path, *, quality=70, max_side=1600, out=None, root: str | None = None) -> str:
    """**PPT 瘦身**：把包里的图片重新压一遍（JPEG 降质量、大图限长边），**压不小的就留着原样**。

    这是 PPT 动辄上百 MB 的真正原因——一份演示里塞了几十张手机原图。"""
    import io as _io
    import zipfile

    from PIL import Image

    q = in_path(path, root)
    with zipfile.ZipFile(str(q)) as z:
        items = {n: z.read(n) for n in z.namelist()}
    media = _pptx_media(q)
    if not media:
        raise RuntimeError("这份演示里没有图片，压不出效果")
    saved = 0
    for name in media:
        old = items[name]
        ext = pathlib.Path(name).suffix.lower().lstrip(".")
        if ext not in ("jpg", "jpeg", "png"):
            continue                     # 别的格式换了字节 PowerPoint 可能不认
        try:
            with Image.open(_io.BytesIO(old)) as im:
                im.load()
                if max(im.size) > int(max_side or 1600):
                    k = float(max_side) / max(im.size)
                    im = im.resize((max(1, int(im.width * k)), max(1, int(im.height * k))), Image.LANCZOS)
                buf = _io.BytesIO()
                if ext in ("jpg", "jpeg"):
                    im.convert("RGB").save(buf, "JPEG", quality=int(quality or 70), optimize=True)
                else:
                    im.convert("RGBA" if "A" in im.mode else "RGB").save(buf, "PNG", optimize=True)
                new = buf.getvalue()
        except Exception:                                      # noqa: BLE001
            continue
        if len(new) < len(old):
            saved += len(old) - len(new)
            items[name] = new
    if saved == 0:
        raise RuntimeError("这些图片已经压不动了（都不大，或者压完反而更大）")
    target = q.parent / ("%s_瘦身.pptx" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    with zipfile.ZipFile(str(dst), "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in items.items():
            z.writestr(n, data)
    return str(dst)


def pptx_resize(path, *, ratio="16:9", out=None, root: str | None = None) -> str:
    """**改页面尺寸**：`16:9` / `4:3` 或直接给 `宽,高`（厘米）。所有形状**等比跟着缩**。"""
    from pptx.util import Cm, Emu

    q, prs = _pptx_open(path, root)
    presets = {"16:9": (33.87, 19.05), "4:3": (25.4, 19.05), "16:10": (33.87, 21.17)}
    key = str(ratio or "").strip()
    if key in presets:
        w_cm, h_cm = presets[key]
    else:
        try:
            a, b = [float(x) for x in re.split(r"[,，x×*]", key)]
            w_cm, h_cm = a, b
        except ValueError:
            raise RuntimeError("ratio 只能是 %s，或者写成「宽,高」（厘米）" % "、".join(presets))
    if not (5 <= w_cm <= 200 and 5 <= h_cm <= 200):
        raise RuntimeError("尺寸要在 5…200 厘米之间（现在是 %s × %s）" % (w_cm, h_cm))
    old_w, old_h = prs.slide_width, prs.slide_height
    new_w, new_h = Cm(w_cm), Cm(h_cm)
    kx = float(new_w) / float(old_w)
    ky = float(new_h) / float(old_h)
    for slide in prs.slides:
        for sh in slide.shapes:
            sh.left = Emu(int(int(sh.left or 0) * kx))
            sh.top = Emu(int(int(sh.top or 0) * ky))
            if sh.width:
                sh.width = Emu(int(int(sh.width) * kx))
            if sh.height:
                sh.height = Emu(int(int(sh.height) * ky))
    prs.slide_width, prs.slide_height = new_w, new_h
    return _pptx_save(q, prs, [path], root)


def pptx_manage_slides(path, *, action="drop_notes", pages=None, out=None, root: str | None = None) -> str:
    """整治幻灯片：`drop_notes` 删备注 / `drop_hidden` 删隐藏页 / `delete` 删指定页（`pages="2,4"`）。"""
    q, prs = _pptx_open(path, root)
    slides = list(prs.slides)
    if action == "drop_notes":
        hit = 0
        for slide in slides:
            if slide.has_notes_slide and (slide.notes_slide.notes_text_frame.text or "").strip():
                slide.notes_slide.notes_text_frame.text = ""
                hit += 1
        if hit == 0:
            raise RuntimeError("这份演示本来就没有备注")
    elif action == "drop_hidden":
        doomed = [i for i, s in enumerate(slides) if s.element.get("show") == "0"]
        if not doomed:
            raise RuntimeError("没有隐藏的幻灯片")
        for i in reversed(doomed):
            prs.slides._sldIdLst.remove(prs.slides._sldIdLst[i])
    elif action == "delete":
        picks = [int(x) - 1 for x in re.split(r"[,，]", str(pages or "")) if x.strip().isdigit()]
        if not picks:
            raise RuntimeError("delete 要给 pages=页号（如 2,4；页码从 1 起）")
        bad = [p + 1 for p in picks if p < 0 or p >= len(slides)]
        if bad:
            raise RuntimeError("没有这些页：%s（这份演示共 %d 页）" % ("、".join(map(str, bad)), len(slides)))
        if len(picks) >= len(slides):
            raise RuntimeError("会把页删光——留一页再删")
        for i in sorted(picks, reverse=True):
            prs.slides._sldIdLst.remove(prs.slides._sldIdLst[i])
    else:
        raise RuntimeError("action 只能是 drop_notes / drop_hidden / delete（现在是 %s）" % action)
    return _pptx_save(q, prs, [path], root)


def pptx_extract_notes(path, *, out=None, root: str | None = None) -> str:
    """把**备注**抽成一份文本（一页一段）——讲稿、逐字稿那种用法。"""
    q, prs = _pptx_open(path, root)
    parts = []
    for i, slide in enumerate(prs.slides, start=1):
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            t = (slide.notes_slide.notes_text_frame.text or "").strip()
            if t:
                parts.append("--- 第 %d 页 ---\n%s" % (i, t))
    if not parts:
        raise RuntimeError("这份演示没有备注")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_备注.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text("\n\n".join(parts) + "\n", encoding="utf-8")
    return str(dst)


def pptx_to_longimage(path, *, dpi=110, gap=0, bg="#ffffff", out=None, root: str | None = None) -> str:
    """**PPT → 长图**：每页渲染成图再纵向拼成一张（发群里看的那种）。

    两跳：LibreOffice 出 PDF → PDFium 逐页栅格化 → 纵向拼接（与「Office 转图片」同源）。"""
    import pypdfium2 as pdfium

    q = in_path(path, root)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_长图.jpg" % q.stem)
    dst = _avoid_clobber(target, [path])
    with Scratch("ppt2img") as sc:
        mid = sc.file("mid.pdf")
        from office_service import lobridge as _lo

        _lo.convert(q, mid)
        doc = pdfium.PdfDocument(str(mid))
        try:
            imgs = []
            scale = float(dpi or 110) / 72.0
            for i in range(len(doc)):
                pil = doc[i].render(scale=scale).to_pil().convert("RGB")
                p = sc.file("p%04d.png" % i)
                pil.save(str(p))
                imgs.append(str(p))
        finally:
            doc.close()
        # 拼接走同一支实现（纵向），别在这儿再写一遍
        return image_concat(imgs, axis="vertical", gap=int(gap or 0), bg=bg, out=str(dst), root=None)


# ---------------------------------------------------------------------------
# PPT：批注与保护（第三批）
#
# 与 Word 那边同源：批注要动包里的 XML，python-pptx 没建模，所以同样走 zip 层定点手术。
# ---------------------------------------------------------------------------

def _pptx_check(q: pathlib.Path) -> None:
    if q.suffix.lower() != ".pptx":
        raise RuntimeError("这一支只吃 .pptx（旧格式 .ppt 先「转为 pptx」）：%s" % q.suffix)


def _pptx_comment_parts(items: dict) -> list:
    return [n for n in items if re.match(r"^ppt/comments?/", n, re.I) and n.lower().endswith(".xml")]


def _pptx_authors(items: dict) -> dict:
    """`作者 id → 姓名`：批注里只存 id，名字在 `ppt/commentAuthors.xml`（新版叫 `ppt/authors.xml`）。"""
    found = {}
    for n in items:
        if not re.match(r"^ppt/(commentAuthors|authors)\.xml$", n, re.I):
            continue
        s = items[n].decode("utf-8", "surrogateescape")
        for m in re.finditer(r"<(?:\w+:)?(?:cmAuthor|author)\b([^>]*)>", s):
            a = m.group(1)
            i = _attr(a, "id")
            if i:
                found[i] = _attr(a, "name") or _attr(a, "initials") or i
    return found


def _pptx_comment_slides(items: dict) -> dict:
    """`批注部件 → 第几页`：关系是 `ppt/slides/_rels/slideN.xml.rels` 指过去的（Target 是相对路径）。"""
    import posixpath

    where = {}
    for n in items:
        m = re.match(r"^ppt/slides/_rels/slide(\d+)\.xml\.rels$", n, re.I)
        if not m:
            continue
        for tag in re.findall(r"<Relationship\b[^>]*/>", items[n].decode("utf-8", "surrogateescape")):
            if _rel_kind(tag) != "comments":
                continue
            tgt = _attr(tag, "Target").lstrip("/")
            where[posixpath.normpath(posixpath.join("ppt/slides", tgt))] = int(m.group(1))
    return where


def pptx_comments(path, *, action="read", out=None, root: str | None = None):
    """**PPT 批注**：`read` 把批注列出来（哪一页、谁、什么时候、写了什么；**不产文件**）；
    `remove` 把所有批注清掉（**幻灯片本身一个字不动**）。"""
    q = in_path(path, root)
    _pptx_check(q)
    items = _zip_parts(q)
    parts = _pptx_comment_parts(items)
    if not parts:
        raise RuntimeError("这份演示文稿里没有批注")

    if action == "read":
        authors = _pptx_authors(items)
        where = _pptx_comment_slides(items)
        found = {}
        for n in sorted(parts):
            s = items[n].decode("utf-8", "surrogateescape")
            page = where.get(n)
            for m in re.finditer(r"<(?:\w+:)?cm\b([^>]*)>(.*?)</(?:\w+:)?cm>", s, re.S):
                attrs, body = m.group(1), m.group(2)
                text = _xml_text(body)[:160]
                if not text:
                    continue
                who = authors.get(_attr(attrs, "authorId"), "") or "（没署名）"
                when = (_attr(attrs, "dt") or "")[:10]
                where_ = ("第 %d 页 · " % page) if page else ""
                found["%d. %s%s" % (len(found) + 1, where_, ("%s %s" % (who, when)).strip())] = text
        if not found:
            raise RuntimeError("这份演示文稿有批注部件，但一条批注都没有")
        return {"file": q.name, "count": len(found), "comments": found}

    if action == "remove":
        kept = {}
        for n, data in items.items():
            low = n.lower()
            if re.match(r"^ppt/comments?/", low) or low in ("ppt/commentauthors.xml", "ppt/authors.xml"):
                continue
            if low == "[content_types].xml":
                data = _drop_content_type(data, ("/ppt/comments", "/commentauthors", "/ppt/authors"))
            elif low.endswith(".rels"):
                data = _drop_relationship(data, ("comments", "commentAuthors", "authors"))
            kept[n] = data
        target = q.parent / ("%s_清批注.pptx" % q.stem)
        dst = out_path(_avoid_clobber(target, [path]), root)
        _zip_write(dst, kept)
        return str(dst)

    raise RuntimeError("action 只能是 read 或 remove（现在是 %s）" % action)


_MARK_FINAL_FMTID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}"
_CUSTOM_PROPS_CT = "application/vnd.openxmlformats-officedocument.custom-properties+xml"
_CUSTOM_PROPS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties"
_MARK_FINAL_RE = re.compile(r'<property\b[^>]*\bname="_MarkAsFinal"[^>]*(?:/>|>.*?</property>)', re.S)


def _add_content_type_override(data: bytes, part: str, ctype: str) -> bytes:
    """往 `[Content_Types].xml` 里补一条 Override（已经有了就不动）。"""
    s = data.decode("utf-8", "surrogateescape")
    if part in s:
        return data
    entry = '<Override PartName="%s" ContentType="%s"/>' % (part, ctype)
    if "</Types>" in s:
        s = s.replace("</Types>", entry + "</Types>", 1)
    else:                                              # 根元素写成自闭合的（少见）：摊开它
        s = re.sub(r"<Types\b([^>]*)/>", lambda m: "<Types%s>%s</Types>" % (m.group(1), entry), s, count=1)
    return s.encode("utf-8", "surrogateescape")


def _add_relationship(data: bytes, kind: str, target: str) -> bytes:
    """往 rels 里补一条关系（rId 取没被占用的最小号）。"""
    s = data.decode("utf-8", "surrogateescape")
    used = set(re.findall(r'Id="([^"]*)"', s))
    n = 1
    while ("rId%d" % n) in used:
        n += 1
    entry = '<Relationship Id="rId%d" Type="%s" Target="%s"/>' % (n, kind, target)
    if "</Relationships>" in s:
        s = s.replace("</Relationships>", entry + "</Relationships>", 1)
    else:
        s = re.sub(r"<Relationships\b([^>]*)/>",
                   lambda m: "<Relationships%s>%s</Relationships>" % (m.group(1), entry), s, count=1)
    return s.encode("utf-8", "surrogateescape")


def _mark_final(items: dict, on: bool) -> None:
    """在 `docProps/custom.xml` 里写 / 删 `_MarkAsFinal`——Office 三件套**共用**的「标记为最终」。

    文件级就存在这个自定义属性里：打开时顶一条黄条、默认不让直接改，点「仍然编辑」仍可改。"""
    raw = items.get("docProps/custom.xml")
    if raw is None:
        if not on:
            raise RuntimeError("这份文件没有被标记为最终")
        items["docProps/custom.xml"] = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
            '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"'
            ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
            '<property fmtid="%s" pid="2" name="_MarkAsFinal"><vt:bool>true</vt:bool></property>'
            '</Properties>' % _MARK_FINAL_FMTID).encode("utf-8")
        items["[Content_Types].xml"] = _add_content_type_override(
            items["[Content_Types].xml"], "/docProps/custom.xml", _CUSTOM_PROPS_CT)
        if "_rels/.rels" in items:
            items["_rels/.rels"] = _add_relationship(
                items["_rels/.rels"], _CUSTOM_PROPS_REL, "docProps/custom.xml")
        return
    s = raw.decode("utf-8", "surrogateescape")
    if on:
        if _MARK_FINAL_RE.search(s):
            return                                     # 已经有了，别写第二条
        pid = max([int(x) for x in re.findall(r'pid="(\d+)"', s)] or [1]) + 1
        if "</Properties>" not in s:
            raise RuntimeError("docProps/custom.xml 的结构看不懂，标记不了")
        prop = ('<property fmtid="%s" pid="%d" name="_MarkAsFinal"><vt:bool>true</vt:bool></property>'
                % (_MARK_FINAL_FMTID, pid))
        s = s.replace("</Properties>", prop + "</Properties>", 1)
    else:
        s2 = _MARK_FINAL_RE.sub("", s)
        if s2 == s:
            raise RuntimeError("这份文件没有被标记为最终")
        s = s2
    items["docProps/custom.xml"] = s.encode("utf-8", "surrogateescape")


def pptx_protect(path, *, out=None, root: str | None = None) -> str:
    """**标记为最终**：打开时顶一条「标记为最终」的提示、默认不让直接改（点「仍然编辑」仍可改）。

    ⚠️ PPT **没有**本地可用的「限制编辑」——真正的限制权限要 IRM 服务器，这里不做。
    所以这一支是**提醒 + 防误改**，不是加密；要「打不开」请用 PDF「加密」那一支。"""
    q = in_path(path, root)
    _pptx_check(q)
    items = _zip_parts(q)
    _mark_final(items, True)
    target = q.parent / ("%s_标记为最终.pptx" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    _zip_write(dst, items)
    return str(dst)


def pptx_unprotect(path, *, out=None, root: str | None = None) -> str:
    """**撤掉标记**：把「标记为最终」拿掉（顺带清掉旧版留下的口令校验块 `p14:modifyVerifier`）。"""
    q = in_path(path, root)
    _pptx_check(q)
    items = _zip_parts(q)
    hit = 0
    if items.get("docProps/custom.xml") is not None:
        try:
            _mark_final(items, False)
            hit += 1
        except RuntimeError:
            pass
    for n in list(items):
        if not re.match(r"^ppt/presentation\.xml$", n, re.I):
            continue
        s = items[n].decode("utf-8", "surrogateescape")
        s2 = re.sub(r"<p14:modifyVerifier\b[^>]*/>", "", s)
        if s2 != s:
            items[n] = s2.encode("utf-8", "surrogateescape")
            hit += 1
    if not hit:
        raise RuntimeError("这份演示文稿没有加保护")
    target = q.parent / ("%s_解除保护.pptx" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    _zip_write(dst, items)
    return str(dst)


# ---------------------------------------------------------------------------
# 图片第二批：水印 / 证件照 / 压到指定体积 / 旋转调色 / 打码 / EXIF / GIF / base64 / ICO
#
# 全部走 Pillow（MIT-CMU，已在包里）。三条贯穿的规矩：
#   ① 带 alpha 的图一进一出**别把透明弄没了**（转 jpg 要垫白底，这条 `image_convert` 已处理，
#      新加的这几支同样要小心——比如调色、旋转都不能悄悄把 RGBA 拍成 RGB）；
#   ② **元数据是隐私**：手机拍的图带 GPS，发原图等于发住址。所以「擦 EXIF」是这一批里
#      最该有的一支，而所有**新产物默认不带源图的 EXIF**（这是我们替用户做的选择）。
#   ③ 尺寸类参数单位要说清：`_ID_PHOTOS` 用毫米（证件照的行话），其余用像素。
# ---------------------------------------------------------------------------

# 证件照规格（毫米，300dpi 下的像素 = mm / 25.4 * 300）
_ID_PHOTOS = {
    "1inch": (25, 35), "small1": (22, 32), "2inch": (35, 49), "small2": (35, 45),
    "passport": (33, 48), "visa": (33, 48), "driver": (22, 32),
}
_ID_BG = {"white": (255, 255, 255), "blue": (67, 142, 219), "red": (215, 0, 0),
          "gray": (222, 222, 222)}


def image_watermark(path, *, text=None, image=None, mode="tile", opacity=30, angle=30,
                    size=40, color="#808080", position="bottom-right", out=None,
                    root: str | None = None) -> str:
    """**给图片加水印**：文字或图片，`mode="tile"` 平铺整张 / `"single"` 只放一处（`position` 定位置）。"""
    from PIL import Image, ImageDraw

    if not text and not image:
        raise RuntimeError("要么给 text（水印文字），要么给 image（水印图片）")
    q = in_path(path, root)
    with Image.open(str(q)) as src:
        base = src.convert("RGBA")
    w, h = base.size
    if image:
        with Image.open(str(in_path(image, root))) as m:
            mark = m.convert("RGBA")
        if mode == "single":
            mark = mark.resize((max(1, int(w * 0.25)), int(mark.height * (w * 0.25) / max(mark.width, 1))), Image.LANCZOS)
    else:
        font = _cjk_font(int(size or 40))
        if font is None:
            raise RuntimeError("系统里找不到中文字体，写不了文字水印（可以改用图片水印）")
        probe = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
        box = probe.textbbox((0, 0), str(text), font=font)
        tw, th = max(1, box[2] - box[0]), max(1, box[3] - box[1])
        pad = 12
        mark = Image.new("RGBA", (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
        ImageDraw.Draw(mark).text((pad - box[0], pad - box[1]), str(text), font=font,
                                  fill=_hex_rgba(color, int(opacity or 30)))
    alpha = int(255 * float(opacity or 30) / 100.0)
    a = mark.getchannel("A").point(lambda v: int(v * alpha / 255))
    mark.putalpha(a)
    if mode == "tile":
        tile = mark.rotate(float(angle or 0), expand=True, resample=Image.BICUBIC)
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        step_x = max(1, tile.width + int(tile.width * 0.3))
        step_y = max(1, tile.height + int(tile.height * 0.6))
        for y in range(-tile.height, h + tile.height, step_y):
            for x in range(-tile.width, w + tile.width, step_x):
                layer.alpha_composite(tile, (x, y))
    else:
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        mw, mh = mark.size
        m = max(8, int(min(w, h) * 0.03))
        spots = {"bottom-right": (w - mw - m, h - mh - m), "bottom-left": (m, h - mh - m),
                 "top-right": (w - mw - m, m), "top-left": (m, m),
                 "center": ((w - mw) // 2, (h - mh) // 2)}
        if position not in spots:
            raise RuntimeError("position 只能是 %s" % "、".join(spots))
        layer.alpha_composite(mark, spots[str(position)])
    out_im = Image.alpha_composite(base, layer)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_水印%s" % (q.stem, q.suffix))
    return _save_image(out_im, _avoid_clobber(target, [path]), q.suffix)


def _hex_rgba(color, alpha=255):
    from PIL import ImageColor

    try:
        r, g, b = ImageColor.getrgb(str(color))[:3]
    except ValueError as e:
        raise RuntimeError("颜色看不懂：%s（用 #rrggbb 或颜色名）" % color) from e
    return (r, g, b, max(0, min(255, alpha)))


def _save_image(im, target, suffix: str) -> str:
    """按后缀存（jpg 要垫白底，别把透明变成黑块）。**一律不带 EXIF**——见本节开头第②条。"""
    ext = str(suffix).lower().lstrip(".")
    if ext in ("jpg", "jpeg"):
        from PIL import Image

        if "A" in im.mode:
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.getchannel("A"))
            im = bg
        else:
            im = im.convert("RGB")
        im.save(str(target), quality=92)
    else:
        im.save(str(target))
    return str(target)


def image_id_photo(path, *, spec="1inch", bg="white", dpi=300, out=None, root: str | None = None) -> str:
    """**证件照**：按规格裁成标准尺寸并换底色。

    `spec`：`1inch` 一寸 25×35mm / `small1` 小一寸 22×32 / `2inch` 二寸 35×49 /
    `small2` 小二寸 35×45 / `passport`·`visa` 33×48。`bg`：white / blue / red / gray。

    ⚠️ **人脸位置我们不认**——按**画面上部**留头（人像照的常规构图），所以源图最好已经是
    端正的半身照。要精确对齐得有人脸检测，那是另一件事。"""
    from PIL import Image

    if spec not in _ID_PHOTOS:
        raise RuntimeError("规格只能是 %s（现在是 %s）" % ("、".join(_ID_PHOTOS), spec))
    if bg not in _ID_BG:
        raise RuntimeError("底色只能是 %s（现在是 %s）" % ("、".join(_ID_BG), bg))
    mm_w, mm_h = _ID_PHOTOS[spec]
    px_w = int(round(mm_w / 25.4 * int(dpi or 300)))
    px_h = int(round(mm_h / 25.4 * int(dpi or 300)))
    q = in_path(path, root)
    with Image.open(str(q)) as src:
        im = src.convert("RGB")
    # 按目标比例**从上部**裁（人像的头在上半部分），再缩到规格尺寸
    k = max(px_w / im.width, px_h / im.height)
    im = im.resize((max(1, int(im.width * k + 0.5)), max(1, int(im.height * k + 0.5))), Image.LANCZOS)
    left = (im.width - px_w) // 2
    top = int((im.height - px_h) * 0.18)          # 往上偏一点：别把头顶裁掉
    top = max(0, min(top, im.height - px_h))
    im = im.crop((left, top, left + px_w, top + px_h))
    canvas = Image.new("RGB", (px_w, px_h), _ID_BG[bg])
    canvas.paste(im, (0, 0))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%s_%s.jpg" % (q.stem, spec, bg))
    dst = out_path(_avoid_clobber(target, [path]), root)
    canvas.save(str(dst), quality=95, dpi=(int(dpi or 300), int(dpi or 300)))
    return str(dst)


def image_compress_to_size(path, *, target_kb=200, out=None, root: str | None = None) -> str:
    """**压到指定体积**（报名系统卡 200KB 那种）：JPEG 二分调质量；还不够就再缩边长。

    ⚠️ 产物**一律是 JPEG**（要卡体积，别的格式做不到），所以带透明的图会被垫白底。
    压不到就给个数报错，不硬塞一个糊掉的图。"""
    from PIL import Image

    limit = int(float(target_kb or 0) * 1024)
    if limit < 1024:
        raise RuntimeError("目标体积太小了（至少 1KB，现在是 %s）" % target_kb)
    q = in_path(path, root)
    with Image.open(str(q)) as src:
        base = src.convert("RGBA")
        bg = Image.new("RGB", base.size, (255, 255, 255))
        bg.paste(base, mask=base.getchannel("A"))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_压到%dKB.jpg" % (q.stem, limit // 1024))
    dst = out_path(_avoid_clobber(target, [path]), root)
    work = bg
    for shrink in (1.0, 0.85, 0.7, 0.55, 0.45, 0.35):
        if shrink < 1.0:
            work = bg.resize((max(16, int(bg.width * shrink)), max(16, int(bg.height * shrink))), Image.LANCZOS)
        lo, hi, best = 10, 95, None
        while lo <= hi:
            mid = (lo + hi) // 2
            work.save(str(dst), quality=mid, optimize=True)
            if dst.stat().st_size <= limit:
                best = mid
                lo = mid + 1
            else:
                hi = mid - 1
        if best is not None:
            work.save(str(dst), quality=best, optimize=True)
            return str(dst)
    dst.unlink(missing_ok=True)
    raise RuntimeError("缩到 %d%% 还是压不到 %dKB（原图 %d×%d）——先裁小一点，或把目标放宽"
                       % (35, limit // 1024, bg.width, bg.height))


def image_rotate(path, *, angle=90, flip="none", out=None, root: str | None = None) -> str:
    """**旋转 / 翻转**：`angle` 任意角度（非 90 倍数会补透明边）；`flip` = none / horizontal / vertical / both。"""
    from PIL import Image

    q = in_path(path, root)
    with Image.open(str(q)) as src:
        im = src.convert("RGBA") if "A" in src.mode or src.mode == "P" else src.convert("RGB")
    if flip not in ("none", "horizontal", "vertical", "both"):
        raise RuntimeError("flip 只能是 none / horizontal / vertical / both（现在是 %s）" % flip)
    if flip in ("horizontal", "both"):
        im = im.transpose(Image.FLIP_LEFT_RIGHT)
    if flip in ("vertical", "both"):
        im = im.transpose(Image.FLIP_TOP_BOTTOM)
    a = float(angle or 0)
    if a % 360:
        im = im.rotate(a, expand=True, resample=Image.BICUBIC)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_转%s%s" % (q.stem, _safe_name(str(int(a)), "0"), q.suffix))
    return _save_image(im, _avoid_clobber(target, [path]), q.suffix)


def image_adjust(path, *, brightness=0, contrast=0, saturation=0, sharpness=0, blur=0,
                 out=None, root: str | None = None) -> str:
    """**调色**：亮度/对比度/饱和度/锐化/模糊，都是 **-100…100**（0 = 不动）。

    亮度、对比度、饱和度、锐化走 PIL 的 `ImageEnhance`（值是 1.0 中性）；
    模糊是**半径**（0 = 不糊）。"""
    from PIL import Image, ImageEnhance, ImageFilter

    q = in_path(path, root)
    with Image.open(str(q)) as src:
        im = src.convert("RGBA") if "A" in src.mode else src.convert("RGB")
    changed = False
    for name, val, enh in (("brightness", brightness, ImageEnhance.Brightness),
                           ("contrast", contrast, ImageEnhance.Contrast),
                           ("saturation", saturation, ImageEnhance.Color),
                           ("sharpness", sharpness, ImageEnhance.Sharpness)):
        v = float(val or 0)
        if v == 0:
            continue
        if not -100 <= v <= 100:
            raise RuntimeError("%s 要在 -100…100 之间（现在是 %s）" % (name, val))
        im = enh(im).enhance(1.0 + v / 100.0)
        changed = True
    b = float(blur or 0)
    if b > 0:
        if b > 50:
            raise RuntimeError("模糊半径最大 50（现在是 %s）" % blur)
        im = im.filter(ImageFilter.GaussianBlur(b))
        changed = True
    if not changed:
        raise RuntimeError("五样都没给——至少要调一样（亮度/对比度/饱和度/锐化/模糊）")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_调色%s" % (q.stem, q.suffix))
    return _save_image(im, _avoid_clobber(target, [path]), q.suffix)


def image_frame(path, *, width=12, color="#ffffff", radius=0, shape="rect", out=None,
                root: str | None = None) -> str:
    """**边框 / 圆角 / 圆形头像**：`shape="circle"` 时裁成圆形（头像那种），`radius` 是圆角半径（px）。"""
    from PIL import Image, ImageDraw

    q = in_path(path, root)
    with Image.open(str(q)) as src:
        im = src.convert("RGBA")
    w = max(0, int(width or 0))
    if w > min(im.size) // 2:
        raise RuntimeError("边框太宽了（图才 %d×%d）" % im.size)
    if shape not in ("rect", "circle"):
        raise RuntimeError("shape 只能是 rect 或 circle（现在是 %s）" % shape)
    fill = _hex_rgba(color, 255)
    out_im = Image.new("RGBA", (im.width + w * 2, im.height + w * 2), fill)
    if shape == "circle":
        side = min(im.size)
        sq = im.crop(((im.width - side) // 2, (im.height - side) // 2,
                      (im.width - side) // 2 + side, (im.height - side) // 2 + side))
        mask = Image.new("L", (side, side), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, side - 1, side - 1), fill=255)
        base = Image.new("RGBA", (side + w * 2, side + w * 2), fill)
        circ_mask = Image.new("L", (side + w * 2, side + w * 2), 0)
        ImageDraw.Draw(circ_mask).ellipse((0, 0, side + w * 2 - 1, side + w * 2 - 1), fill=255)
        inner = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        inner.paste(sq, (0, 0), mask)
        base.paste(inner, (w, w), inner)
        base.putalpha(circ_mask)
        out_im = base
    else:
        layer = im
        if radius > 0:
            r = int(radius)
            if r > min(im.size) // 2:
                raise RuntimeError("圆角半径比图还大（图才 %d×%d）" % im.size)
            mask = Image.new("L", im.size, 0)
            ImageDraw.Draw(mask).rounded_rectangle((0, 0, im.width - 1, im.height - 1), radius=r, fill=255)
            layer = Image.new("RGBA", im.size, (0, 0, 0, 0))
            layer.paste(im, (0, 0), mask)
        out_im.paste(layer, (w, w), layer)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%s%s" % (q.stem, "头像" if shape == "circle" else "边框", q.suffix))
    return _save_image(out_im, _avoid_clobber(target, [path]), q.suffix)


def image_mosaic(path, *, box=None, mode="mosaic", strength=12, out=None, root: str | None = None) -> str:
    """**局部打码**：`box="x1,y1,x2,y2"`（像素）指定区域；`mode="mosaic"` 马赛克 / `"blur"` 高斯模糊。

    ⚠️ **这是「糊掉」，不是「删掉」**——原图信息还在像素里，只是看不清。要真删得裁掉那块。"""
    from PIL import Image, ImageFilter

    if not box:
        raise RuntimeError("要指定区域（box=x1,y1,x2,y2，像素）")
    q = in_path(path, root)
    with Image.open(str(q)) as src:
        im = src.convert("RGB")
        try:
            x1, y1, x2, y2 = [int(float(x.strip())) for x in str(box).replace("，", ",").split(",")]
        except ValueError:
            raise RuntimeError("box 要写成 x1,y1,x2,y2 四个数（现在是 %s）" % box)
        x1, x2 = sorted((max(0, x1), min(im.width, x2)))
        y1, y2 = sorted((max(0, y1), min(im.height, y2)))
        if x2 - x1 < 2 or y2 - y1 < 2:
            raise RuntimeError("这块区域太小（%d×%d）或者落在图外了" % (x2 - x1, y2 - y1))
        region = im.crop((x1, y1, x2, y2))
        if mode == "mosaic":
            n = max(2, int(strength or 12))
            small = region.resize((max(1, region.width // n), max(1, region.height // n)), Image.BILINEAR)
            im.paste(small.resize(region.size, Image.NEAREST), (x1, y1))
        elif mode == "blur":
            im.paste(region.filter(ImageFilter.GaussianBlur(float(strength or 12))), (x1, y1))
        else:
            raise RuntimeError("mode 只能是 mosaic 或 blur（现在是 %s）" % mode)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_打码%s" % (q.stem, q.suffix))
    return _save_image(im, _avoid_clobber(target, [path]), q.suffix)


_EXIF_WANTED = {
    271: "厂商", 272: "机型", 274: "方向", 305: "软件", 306: "修改时间",
    36867: "拍摄时间", 36868: "数字化时间", 315: "作者", 33437: "光圈", 34855: "ISO",
    33434: "曝光时间", 37386: "焦距", 42036: "镜头",
}


def image_exif(path, *, action="read", datetime=None, out=None,
               root: str | None = None):
    """**EXIF**：`read` 读出来 / `strip` 擦干净（**发图前该做的一步**）/ `set-date` 改拍摄时间。

    `read` 时若有 GPS 会单独列出来——手机原图的 GPS 就是住址，这一条值得在界面上说一句。"""
    from PIL import Image
    from PIL.ExifTags import GPSTAGS, TAGS

    q = in_path(path, root)
    with Image.open(str(q)) as im:
        info = {}
        try:
            ex = im.getexif()
        except Exception:                                      # noqa: BLE001
            ex = None
        for tag, val in (ex or {}).items():
            name = _EXIF_WANTED.get(tag) or TAGS.get(tag, str(tag))
            if name in ("MakerNote", "UserComment", "PrintImageMatching"):
                continue
            info[str(name)] = str(val)[:80]
        gps = {}
        if ex:
            try:
                g = ex.get_ifd(0x8825)
                for k, v in (g or {}).items():
                    gps[GPSTAGS.get(k, str(k))] = str(v)
            except Exception:                                  # noqa: BLE001
                gps = {}
        if action == "read":
            return {"file": q.name, "size": "%d×%d" % im.size, "exif": info,
                    "gps": gps or "（没有 GPS，好）", "has_exif": bool(info or gps)}
        if action == "strip":
            if not info and not gps:
                raise RuntimeError("这张图本来就没有 EXIF（不用擦）")
            clean = im.convert("RGBA") if "A" in im.mode else im.convert("RGB")
            target = pathlib.Path(str(out)) if out else q.parent / ("%s_去信息%s" % (q.stem, q.suffix))
            # 返回**路径**（不是 dict）：产文件的动作要能被界面登记进项目、也要能给「复制路径」
            return _save_image(clean, _avoid_clobber(target, [path]), q.suffix)
        if action == "set-date":
            if not datetime:
                raise RuntimeError("set-date 要给时间（datetime=2026-10-03 15:04:05）")
            keep = im.convert("RGBA") if "A" in im.mode else im.convert("RGB")
            ex = im.getexif()
            ex[306] = str(datetime)
            ex[36867] = str(datetime)
            target = pathlib.Path(str(out)) if out else q.parent / ("%s_改时间%s" % (q.stem, q.suffix))
            dst = out_path(_avoid_clobber(target, [path]), root)
            fmt = (im.format or "PNG").upper()
            keep.save(str(dst), format="JPEG" if fmt in ("JPEG", "JPG") else fmt, exif=ex.tobytes())
            return str(dst)
        raise RuntimeError("action 只能是 read / strip / set-date（现在是 %s）" % action)


def image_info(path, *, root: str | None = None) -> dict:
    """图片概况：尺寸 / 格式 / 色彩模式 / DPI / 有没有透明。**不产文件**。"""
    from PIL import Image

    q = in_path(path, root)
    with Image.open(str(q)) as im:
        dpi = im.info.get("dpi")
        return {
            "file": q.name,
            "size": "%d × %d" % im.size,
            "format": (im.format or "?"),
            "mode": im.mode,
            # ⚠️ 值一律**给中性形状**（布尔 / 空串），措辞交给界面那侧的语言包——
            #    这两格原来是中文字面量（"有" / "未标注"），界面一换语言就漏成中文
            "alpha": ("A" in im.mode or im.mode == "P"),
            "dpi": ("%d × %d" % (dpi[0], dpi[1])) if dpi else "",
            "frames": getattr(im, "n_frames", 1),
            "bytes_kb": max(1, q.stat().st_size // 1024),
        }


def image_gif(paths=None, *, action="frames", fps=8, max_side=0, out=None, out_dir=None,
              root: str | None = None) -> str:
    """**GIF**：`frames` 把动图拆成一张张 PNG / `make` 把多张图合成动图 / `compress` 动图瘦身。

    `make` 时 `fps` 是帧率；`compress` 时 `max_side` 限长边。"""
    from PIL import Image

    if action == "make":
        if not paths or len(paths) < 2:
            raise RuntimeError("合成动图要选两张以上")
        frames = []
        for p in paths:
            with Image.open(str(in_path(p, root))) as im:
                frames.append(im.convert("RGBA"))
        base = pathlib.Path(str(out)) if out else pathlib.Path(str(paths[0])).parent / "动图.gif"
        dst = out_path(_avoid_clobber(base, list(paths)), root)
        ms = max(20, int(1000 / max(1, int(fps or 8))))
        frames[0].save(str(dst), save_all=True, append_images=frames[1:], duration=ms, loop=0, disposal=2)
        return str(dst)
    q = in_path(paths[0] if paths else None, root)
    if q.suffix.lower() != ".gif":
        raise RuntimeError("这一支只吃 .gif")
    with Image.open(str(q)) as im:
        if getattr(im, "n_frames", 1) <= 1:
            raise RuntimeError("这是一张静态图，不是动图")
        if action == "frames":
            base = _default_dir(q, out_dir)
            outs = []
            _cap_outputs(im.n_frames, "这次拆帧")
            for i in range(im.n_frames):
                im.seek(i)
                target = base / ("%s_帧%03d.png" % (q.stem, i + 1))
                dst = out_path(_avoid_clobber(target, [str(q)]), root)
                im.convert("RGBA").save(str(dst))
                outs.append(str(dst))
            return str(outs[0]) if len(outs) == 1 else str(outs)
        if action == "compress":
            frames = []
            for i in range(im.n_frames):
                im.seek(i)
                f = im.convert("RGBA")
                if max_side and max(f.size) > int(max_side):
                    k = int(max_side) / max(f.size)
                    f = f.resize((max(1, int(f.width * k)), max(1, int(f.height * k))), Image.LANCZOS)
                # 减色：GIF 最多 256 色，这一步对体积影响最大
                frames.append(f.convert("P", palette=Image.ADAPTIVE, colors=128))
            target = q.parent / ("%s_瘦身.gif" % q.stem)
            dst = out_path(_avoid_clobber(target, [str(q)]), root)
            dur = im.info.get("duration", 100)
            frames[0].save(str(dst), save_all=True, append_images=frames[1:], duration=dur, loop=0, optimize=True)
            if dst.stat().st_size >= q.stat().st_size:
                raise RuntimeError("这个动图压不动了（%dKB → %dKB）" % (q.stat().st_size // 1024, dst.stat().st_size // 1024))
            return str(dst)
    raise RuntimeError("action 只能是 frames / make / compress（现在是 %s）" % action)


def image_encode(path, *, data_uri=False, out=None, root: str | None = None) -> str:
    """**图片 → base64**：一段可以直接贴进代码/HTML 的字符串（`data_uri=True` 带 `data:image/...` 前缀）。"""
    import base64

    q = in_path(path, root)
    ext = q.suffix.lower().lstrip(".")
    mime = {"jpg": "jpeg", "svg": "svg+xml"}.get(ext, ext)
    body = base64.b64encode(q.read_bytes()).decode("ascii")
    text = ("data:image/%s;base64,%s" % (mime, body)) if data_uri else body
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_base64.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [q]), root)
    dst.write_text(text + "\n", encoding="utf-8")
    return str(dst)


def image_decode(path, *, image_format="png", out=None, root: str | None = None) -> str:
    """**base64 → 图片**：把 `image_encode` 出来的那段文本还原成图片文件。"""
    import base64

    q = in_path(path, root)
    raw = q.read_text(encoding="utf-8").strip()
    if raw.startswith("data:") and "," in raw:
        raw = raw.split(",", 1)[1]
    try:
        data = base64.b64decode(re.sub(r"\s+", "", raw), validate=True)
    except Exception as e:                                     # noqa: BLE001
        raise RuntimeError("这段文本不是合法的 base64：%s" % str(e)[:60])
    fmt = str(image_format or "png").lower().lstrip(".")
    if fmt not in ("png", "jpg", "jpeg", "webp", "bmp", "gif"):
        raise RuntimeError("image_format 只能是 png / jpg / webp / bmp / gif")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_还原.%s" % (q.stem, fmt))
    dst = out_path(_avoid_clobber(target, [q]), root)
    dst.write_bytes(data)
    from PIL import Image

    try:
        with Image.open(str(dst)) as im:
            im.verify()
    except Exception:                                          # noqa: BLE001
        dst.unlink(missing_ok=True)
        raise RuntimeError("解出来的字节不是图片（这段 base64 大概是别的东西）")
    return str(dst)


def image_to_ico(path, *, sizes="16,32,48,256", out=None, root: str | None = None) -> str:
    """**图片 → ICO**（网站的 favicon）：一个文件里塞多个尺寸。"""
    from PIL import Image

    q = in_path(path, root)
    try:
        picks = sorted({int(x) for x in re.split(r"[,，]", str(sizes or "16,32,48,256")) if x.strip()})
    except ValueError:
        raise RuntimeError("sizes 要写成「16,32,48」（现在是 %s）" % sizes)
    if not picks or any(s < 16 or s > 256 for s in picks):
        raise RuntimeError("尺寸要在 16…256 之间")
    with Image.open(str(q)) as im:
        base = im.convert("RGBA")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.ico" % q.stem)
    dst = out_path(_avoid_clobber(target, [q]), root)
    base.save(str(dst), format="ICO", sizes=[(s, s) for s in picks])
    return str(dst)


def image_find_duplicates(paths, *, threshold=6, out=None, root: str | None = None) -> str:
    """**找重复图**：把视觉上一样的图归成一组，产出报告（xlsx）。

    判据是**感知哈希**（缩到 8×8 灰度取均值），所以「同一张图存了两遍」和
    「同一张图改过尺寸/压过」都能认出来——不是比字节。`threshold` 是允许的差异位数
    （0 = 一模一样，默认 6 = 很像）。"""
    import pandas as pd
    from PIL import Image

    if not paths or len(paths) < 2:
        raise RuntimeError("这一支要选两张以上")
    th = int(threshold or 0)
    if not 0 <= th <= 20:
        raise RuntimeError("threshold 要在 0…20 之间（现在是 %s）" % threshold)

    def signature(p):
        """感知哈希（缩到 8×8 取均值的 64 位）+ **16×16 灰度签名**。

        ⚠️ 光有哈希不够：**纯色图的哈希恒为全 1**（每个像素都等于均值），于是「红底图」与
        「蓝底图」会被判成同一张。所以同哈希的候选还要再比一遍**像素签名**（平均灰度差）。
        """
        with Image.open(str(in_path(p, root))) as im:
            g = im.convert("L")
            px = list(g.resize((8, 8), Image.LANCZOS).getdata())
            sig = list(g.resize((16, 16), Image.LANCZOS).getdata())
        avg = sum(px) / len(px)
        h = sum((1 << i) for i, v in enumerate(px) if v >= avg)
        return h, sig

    def close(a, b):
        return sum(abs(x - y) for x, y in zip(a, b)) / len(a) <= (6 + th * 3)

    items = [(str(p),) + signature(p) for p in paths]
    groups = []
    for name, h, sig in items:
        for g in groups:
            if bin(g["hash"] ^ h).count("1") <= th and close(g["sig"], sig):
                g["files"].append(name)
                break
        else:
            groups.append({"hash": h, "sig": sig, "files": [name]})
    dups = [g for g in groups if len(g["files"]) > 1]
    if not dups:
        raise RuntimeError("没找到重复的图（%d 张两两都不一样）" % len(items))
    rows = []
    for i, g in enumerate(dups, start=1):
        for f in sorted(g["files"]):
            rows.append({"组": i, "文件": pathlib.Path(f).name, "路径": f,
                         "体积KB": max(1, pathlib.Path(f).stat().st_size // 1024)})
    target = pathlib.Path(str(out)) if out else pathlib.Path(str(paths[0])).parent / "重复图报告.xlsx"
    return _write_table(pd.DataFrame(rows), _avoid_clobber(target, list(paths)), root, sheet_name="重复图")


def image_number(path, *, position="bottom-right", size=28, color="#ffffff", use_name=False,
                 start=1, out=None, root: str | None = None) -> str:
    """**给图叠编号/文件名**（整理素材时用）：右下角一小行字，`use_name=True` 就叠原文件名。"""
    from PIL import Image, ImageDraw

    q = in_path(path, root)
    label = (q.stem if use_name else str(int(start or 1)))
    font = _cjk_font(int(size or 28))
    if font is None:
        raise RuntimeError("系统里找不到中文字体，写不了字")
    with Image.open(str(q)) as src:
        im = src.convert("RGBA")
    layer = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    box = d.textbbox((0, 0), label, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    m = max(6, int(min(im.size) * 0.02))
    spots = {"bottom-right": (im.width - tw - m, im.height - th - m * 2),
             "bottom-left": (m, im.height - th - m * 2),
             "top-right": (im.width - tw - m, m), "top-left": (m, m)}
    if position not in spots:
        raise RuntimeError("position 只能是 %s" % "、".join(spots))
    x, y = spots[str(position)]
    d.rectangle((x - 4, y - 2, x + tw + 4, y + th + 6), fill=(0, 0, 0, 130))
    d.text((x - box[0], y - box[1]), label, font=font, fill=_hex_rgba(color, 255))
    out_im = Image.alpha_composite(im, layer)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_编号%s" % (q.stem, q.suffix))
    return _save_image(out_im, _avoid_clobber(target, [path]), q.suffix)


# ---------------------------------------------------------------------------
# PDF 第二批：书签 / 去空白页 / 去歪斜 / 扫描件增强 / 压到体积 / 遮盖 / 表单 /
#              提取表格 / 页眉页脚 / 贝茨编号 / 附件 / Markdown / 链接 / 合并带书签 / 批注
#
# 三条要写在前面的话：
#   ① **「遮盖」不是「脱敏」**：底下的文字还在内容流里，复制粘贴照样能拿到。
#      所以这一支叫 `pdf-mask-area`（遮盖），不叫 redact——名字骗人比功能少更糟。
#   ② **去歪斜走「内容矩阵」**：把页面内容整体旋转一个小角度（矢量与文字都还在），
#      不是把纸转 90°（那是 `/Rotate`），更不是栅格化。
#   ③ **页眉页脚与中文**：PDF 里写中文要嵌字体，所以这两支把文字**渲成透明图片**贴上去
#      （与「加水印」同一条路）。贝茨编号只有数字与字母，直接用 base14 的 Helvetica。
# ---------------------------------------------------------------------------

def _pdf_outline_items(pdf) -> list:
    """把大纲拍平：`[{层级, 标题, 页码}]`（页码从 1 起；拿不到页码给 None）。"""
    items = []

    def page_of(node):
        """书签指到第几页。

        ⚠️ pikepdf 给的 `destination` 是**它自己的对象**（数组 / 整数），既不是 python list 也不是
        int，`isinstance` 判不出来；而且数组里第一项是**页对象**，拿它去 `pages.index()` 也不可靠。
        所以：按 `objgen` 去页表里对 —— 那是间接对象的身份，比对象相等稳。
        """
        try:
            dest = node.destination
        except Exception:                                      # noqa: BLE001
            return None
        if dest is None:
            return None
        try:
            first = dest[0]
        except Exception:                                      # noqa: BLE001
            try:
                return int(dest) + 1                           # 有的实现直接给页码
            except Exception:                                  # noqa: BLE001
                return None
        try:
            want = first.objgen
        except Exception:                                      # noqa: BLE001
            return None
        for i, pg in enumerate(pdf.pages):
            if pg.obj.objgen == want:
                return i + 1
        return None

    def walk(nodes, depth):
        for node in nodes:
            items.append({"level": depth, "title": str(node.title), "page": page_of(node)})
            walk(node.children or [], depth + 1)

    with pdf.open_outline() as oc:
        walk(oc.root, 1)
    return items


def pdf_read_bookmarks(path, *, root: str | None = None) -> dict:
    """**读书签（大纲）**：拍平成一张清单（层级 / 标题 / 页码）。**不产文件**。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        items = _pdf_outline_items(pdf)
    finally:
        pdf.close()
    if not items:
        raise RuntimeError("这份 PDF 没有书签")
    return {"file": q.name, "count": len(items),
            "bookmarks": [{"%s%s" % ("　" * (it["level"] - 1), it["title"]): ("第 %s 页" % it["page"]) if it["page"] else "—"}
                          for it in items]}


def pdf_split_by_bookmark(path, *, level=1, out_dir=None, root: str | None = None) -> list:
    """**按书签拆分**：第 N 级书签各成一份（从它那一页起，到下一个同级书签为止）。"""
    lv = int(level or 1)
    if lv < 1:
        raise RuntimeError("level 要 ≥1（现在是 %s）" % level)
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        items = [it for it in _pdf_outline_items(pdf) if it["level"] == lv and it["page"]]
        if not items:
            raise RuntimeError("这份 PDF 没有第 %d 级书签（或者书签没指页）" % lv)
        total = len(pdf.pages)
        items.sort(key=lambda x: x["page"])
        base = _default_dir(q, out_dir)
        outs = []
        _cap_outputs(len(items), "这次拆分")
        for i, it in enumerate(items, start=1):
            start = it["page"] - 1
            end = (items[i]["page"] - 1) if i < len(items) else total
            if end <= start:
                continue
            part = pj.new()
            for n in range(start, min(end, total)):
                part.pages.append(pdf.pages[n])
            target = base / ("%s_%02d_%s.pdf" % (q.stem, i, _safe_name(it["title"], "章节")))
            outs.append(save_pdf(part, _avoid_clobber(target, [path]), root))
        if not outs:
            raise RuntimeError("按书签切出来都是空的——检查一下书签页码")
        return outs
    finally:
        pdf.close()


def pdf_drop_blank_pages(path, *, out=None, root: str | None = None) -> str:
    """**去空白页**：一页既没有文本层、也没有内嵌图片，就当空白删掉（扫描件里的空页最常见）。"""
    from pypdf import PdfReader

    q = in_path(path, root)
    reader = PdfReader(str(q))
    pdf = pj.open(str(q))
    try:
        doomed = []
        for i, page in enumerate(reader.pages):
            text = (page.extract_text() or "").strip()
            res = pdf.pages[i].obj.get(pj.Name.Resources)
            xobjs = res.get(pj.Name.XObject) if res is not None else None
            has_img = False
            if xobjs:
                for k in list(xobjs.keys()):
                    if xobjs[k].get(pj.Name.Subtype) == pj.Name.Image:
                        has_img = True
                        break
            if not text and not has_img:
                doomed.append(i)
        if not doomed:
            raise RuntimeError("没有空白页（每一页都有字或图）")
        if len(doomed) >= len(pdf.pages):
            raise RuntimeError("每一页都是空的——那这份 PDF 本来就没什么可留的")
        for i in reversed(doomed):
            del pdf.pages[i]
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_去空页.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def _detect_skew(pil) -> float:
    """估歪斜角（度）：把图缩到小尺寸、二值化，在 -max…max 里找一个让**行投影方差最大**的角度
    ——字行越水平，行方向的投影越「有峰有谷」。"""
    from PIL import Image

    g = pil.convert("L").resize((600, max(1, int(600 * pil.height / max(pil.width, 1)))), Image.BILINEAR)
    g = g.point(lambda v: 0 if v < 128 else 255)
    best, best_score = 0.0, -1.0
    for tenth in range(-80, 81, 5):                            # -8° … 8°，步长 0.5°
        ang = tenth / 10.0
        r = g.rotate(ang, resample=Image.BILINEAR, expand=False, fillcolor=255)
        px = r.load()
        w, h = r.size
        rowsum = []
        for y in range(h):
            s = 0
            for x in range(0, w, 2):
                if px[x, y] < 128:
                    s += 1
            rowsum.append(s)
        if not any(rowsum):
            continue
        mean = sum(rowsum) / len(rowsum)
        score = sum((v - mean) ** 2 for v in rowsum) / len(rowsum)
        if score > best_score:
            best_score, best = score, ang
    return -best                                                # 图转了 +a，纸就歪了 -a


def pdf_deskew(path, *, max_angle=8, dpi=150, pages=None, out=None, root: str | None = None) -> str:
    """**去歪斜**（扫描件必修）：逐页估一个角度，再把**页面内容**整体转回来。

    走的是**内容矩阵**（`q … cm`），所以文字还是文字、矢量还是矢量——不是栅格化。"""
    import pypdfium2 as pdfium

    q = in_path(path, root)
    limit = float(max_angle or 8)
    if not 0 < limit <= 20:
        raise RuntimeError("max_angle 要在 0…20 度之间（现在是 %s）" % max_angle)
    doc = pdfium.PdfDocument(str(q))
    pdf = pj.open(str(q))
    try:
        picks = parse_pages(pages, len(doc), "pages")
        fixed = 0
        for i in picks:
            page = pdf.pages[i]
            x0, y0, w, h = _page_box(page)
            pil = doc[i].render(scale=float(dpi or 150) / 72.0).to_pil()
            ang = _detect_skew(pil)
            if abs(ang) < 0.4 or abs(ang) > limit:
                continue
            a = math.radians(ang)
            cos_a, sin_a = math.cos(a), math.sin(a)
            cx, cy = x0 + w / 2.0, y0 + h / 2.0
            tx = cx - cx * cos_a + cy * sin_a
            ty = cy - cx * sin_a - cy * cos_a
            # ⚠️ 这里要**显式传 pdf**：`page.obj.pdf` 这版 pikepdf 上没有那个属性（踩过两次）
            page.contents_add(pj.Stream(pdf,
                                        ("q %.6f %.6f %.6f %.6f %.4f %.4f cm\n" % (cos_a, sin_a, -sin_a, cos_a, tx, ty)).encode()),
                              prepend=True)
            _draw(pdf, page, b"Q\n")
            fixed += 1
        if fixed == 0:
            raise RuntimeError("这些页看着都是正的（没歪到 0.4 度以上）")
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_去歪斜.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()
        doc.close()


def pdf_enhance(path, *, mode="bw", dpi=200, contrast=True, out=None, root: str | None = None) -> str:
    """**扫描件增强**：`mode="gray"` 转灰提对比 / `"bw"` 二值化（文字最清楚，体积也最小）。

    ⚠️ 这一步会**栅格化**（产物不再有文本层）——扫描件本来就没有文本层，所以不亏。"""
    import pypdfium2 as pdfium
    from PIL import Image

    q = in_path(path, root)
    if mode not in ("gray", "bw"):
        raise RuntimeError("mode 只能是 gray 或 bw（现在是 %s）" % mode)
    doc = pdfium.PdfDocument(str(q))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_增强.pdf" % q.stem)
    dst = _avoid_clobber(target, [path])
    with Scratch("enh") as sc:
        try:
            imgs = []
            for i in range(len(doc)):
                pil = doc[i].render(scale=float(dpi or 200) / 72.0).to_pil().convert("L")
                if contrast:
                    from PIL import ImageOps

                    pil = ImageOps.autocontrast(pil, cutoff=1)
                if mode == "bw":
                    pil = pil.point(lambda v: 255 if v > 160 else 0)
                p = sc.file("p%04d.png" % i)
                pil.convert("RGB").save(str(p))
                imgs.append(str(p))
        finally:
            doc.close()
        return images_to_pdf(imgs, out=str(dst), root=None)


def pdf_compress_to_size(path, *, target_kb=1024, min_dpi=60, out=None, root: str | None = None) -> str:
    """**压到指定体积**：从高到低试「清晰度 × JPEG 质量」，装进目标就收工。

    ⚠️ 走的是**栅格化再压**（体积能压到十分之一），代价是**文本层没了**。要保住文本层就别用这支，
    用「压缩 PDF」（那支只做结构性压缩，压不动多少但什么都不丢）。"""
    q = in_path(path, root)
    limit = int(float(target_kb or 0) * 1024)
    if limit < 10 * 1024:
        raise RuntimeError("目标体积至少 10KB（现在是 %s）" % target_kb)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_压到%dKB.pdf" % (q.stem, limit // 1024))
    dst = out_path(_avoid_clobber(target, [path]), root)
    import pypdfium2 as pdfium
    from PIL import Image

    src_kb = q.stat().st_size // 1024
    if q.stat().st_size <= limit:
        raise RuntimeError("这份 PDF 本来就是 %dKB，已经在目标 %dKB 以内了（不用压）" % (src_kb, limit // 1024))
    doc = pdfium.PdfDocument(str(q))
    smallest = None
    try:
        for dpi in (150, 120, 100, 85, 70, max(30, int(min_dpi or 60))):
            with Scratch("sz") as sc:
                imgs = []
                for i in range(len(doc)):
                    pil = doc[i].render(scale=dpi / 72.0).to_pil().convert("RGB")
                    p = sc.file("p%04d.jpg" % i)
                    pil.save(str(p), "JPEG", quality=60, optimize=True)
                    imgs.append(str(p))
                images_to_pdf(imgs, out=str(dst), root=None)
            size = dst.stat().st_size
            if size <= limit:
                # ⚠️ 还要**比原文件小**才算数：栅格化对「本来就压过的图」可能**反而更大**
                #    （真机踩过：69KB 的图集 PDF 压成了 107KB）。那种情况不算成功。
                if size < q.stat().st_size:
                    return str(dst)
                smallest = smallest if smallest is not None else size
                continue
    finally:
        doc.close()
    dst.unlink(missing_ok=True)
    if smallest is not None:
        raise RuntimeError("能压到 %dKB 以内，但**比原文件还大**（原 %dKB）——这份 PDF 里已经全是压过的图，"
                           "再压只会更糊更大；真要变小就先把页面拆开" % (smallest // 1024, src_kb))
    raise RuntimeError("压到最低清晰度还是超过目标 %dKB（原 %dKB）——分拆之后再压会更好"
                       % (limit // 1024, src_kb))


def pdf_mask_area(path, *, box=None, pages=None, fill="black", mode="box", out=None,
                  root: str | None = None) -> str:
    """**遮盖一块区域**（打黑条/打白条）：`box="x1,y1,x2,y2"`（pt，相对页面左下角）。

    ⚠️⚠️ **这是「盖住」，不是「删掉」**：底下的文字还在内容流里，**复制粘贴照样能拿到**。
    要真删得走「栅格化」那支（把整页变成图，原文就彻底没了）。名字不骗人：这支叫遮盖。"""
    if not box:
        raise RuntimeError("要指定区域（box=x1,y1,x2,y2，单位 pt）")
    if mode not in ("box", "stripe"):
        raise RuntimeError("mode 只能是 box（点区域）或 stripe（整条横带）")
    colors = {"black": (0.0, 0.0, 0.0), "white": (1.0, 1.0, 1.0)}
    if fill not in colors:
        raise RuntimeError("fill 只能是 black 或 white（现在是 %s）" % fill)
    try:
        a, b, c, d = [float(x.strip()) for x in str(box).replace("，", ",").split(",")]
    except ValueError:
        raise RuntimeError("box 要写成 x1,y1,x2,y2 四个数（现在是 %s）" % box)
    r, g, bl = colors[fill]
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        picks = parse_pages(pages, len(pdf.pages), "pages")
        for i in picks:
            page = pdf.pages[i]
            x0, y0, w, h = _page_box(page)
            if mode == "stripe":
                rect = (x0, b, x0 + w, d)
            else:
                rect = (x0 + a, y0 + b, x0 + c, y0 + d)
            if rect[2] - rect[0] < 1 or rect[3] - rect[1] < 1:
                raise RuntimeError("这块区域是空的（检查 box 的方向：单位 pt，相对页面左下角）")
            _draw(pdf, page, ("q %.3f %.3f %.3f rg %.2f %.2f %.2f %.2f re f Q\n"
                              % (r, g, bl, rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1])).encode())
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_遮盖.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_fill_form(path, *, data=None, out=None, root: str | None = None) -> str:
    """**填表单**：`data` 一行一条「字段名=值」。字段名要先从「PDF 概况」或读表单一节拿到。"""
    if not data or not str(data).strip():
        raise RuntimeError("要给数据（一行一条「字段名=值」）")
    pairs = []
    for line in str(data).splitlines():
        if not line.strip():
            continue
        if "=" not in line:
            raise RuntimeError("这一行没有等号：%s（要写成「字段名=值」）" % line)
        k, v = line.split("=", 1)
        pairs.append((k.strip(), v.strip()))
    if not pairs:
        raise RuntimeError("一条数据都没有")
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        acro = pdf.Root.get(pj.Name.AcroForm)
        if acro is None:
            raise RuntimeError("这份 PDF 没有表单（是普通 PDF）")
        fields = {}
        for f in (acro.get(pj.Name.Fields) or []):
            name = str(f.get(pj.Name.T) or "")
            if name:
                fields[name] = f
        if not fields:
            raise RuntimeError("这份 PDF 的表单里没有具名字段")
        hit, missing = 0, []
        for k, v in pairs:
            f = fields.get(k)
            if f is None:
                missing.append(k)
                continue
            f[pj.Name.V] = v
            hit += 1
        if hit == 0:
            raise RuntimeError("字段名都对不上（它有的是：%s）" % "、".join(sorted(fields)[:20]))
        if missing:
            raise RuntimeError("这些字段名不存在：%s（它有的是：%s）"
                               % ("、".join(missing), "、".join(sorted(fields)[:20])))
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_填表.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def _pdf_form_map(acro) -> dict:
    """`完整字段名 → 字段对象`。层级字段名用点连起来（`联系人.姓名`），
    只有**终端**的那些才是真字段——中间那层只是分组，值不在它身上。

    ⚠️ 根那一层的子项挂在 `/Fields` 上，往下的层级才叫 `/Kids`（一个字母之差，
       写错了就「一个字段都找不到」，而报表上看是「这份 PDF 没有表单」）。"""
    out = {}

    def walk(kids, prefix=""):
        for f in (kids or []):
            t = f.get(pj.Name.T)
            name = str(t) if t is not None else ""
            name = ("%s.%s" % (prefix, name)) if (prefix and name) else (name or prefix)
            sub = f.get(pj.Name.Kids) or []
            if sub and f.get(pj.Name.FT) is None:
                walk(sub, name)
                continue
            if name:
                out[name] = f

    walk(acro.get(pj.Name.Fields))
    return out


_FORM_TYPES = {"Tx": "文本", "Btn": "勾选/按钮", "Ch": "选择", "Sig": "签名"}


def _val_text(v) -> str:
    """一个 PDF 值 → 文字。⚠️ **Name 要掉那个斜杠**（`/Tx` → `Tx`、`/Off` → `Off`）。"""
    return str(v).lstrip("/") if isinstance(v, pj.Name) else str(v)


def _pdf_form_fields(path, root=None) -> list:
    """摊平成一串 `(字段名, 类型, 当前值)`。没有表单就返回空。

    ⚠️ 打开走 `open_pdf`，别直接 `pj.open`：拿一份 pptx 进来时 pikepdf 甩的是
       「unable to find trailer dictionary…」这种英文原话（冒烟里抓到的）。"""
    pdf = open_pdf(path, root)
    try:
        acro = pdf.Root.get(pj.Name.AcroForm)
        if acro is None:
            return []
        rows = []
        for name, f in _pdf_form_map(acro).items():
            v = f.get(pj.Name.V)
            if v is None:
                val = ""
            # ⚠️ 判字典要用 isinstance，**不能 `hasattr(v, "keys")`**：pikepdf 每个对象都挂着
            #    keys()，照 hasattr 判会把所有值都当成字典——冒烟里三个字段全成了「（已填）」
            elif isinstance(v, pj.Dictionary):
                val = "（已填）"                          # 签名字段那种
            elif isinstance(v, (pj.Array, list, tuple)):
                val = "、".join(_val_text(x) for x in v)
            else:
                val = _val_text(v)
            rows.append((name, _FORM_TYPES.get(_val_text(f.get(pj.Name.FT)), "其他"), val))
        return rows
    finally:
        pdf.close()


def pdf_form_export(path, *, out=None, root: str | None = None) -> str:
    """**表单数据导出**：把这份 PDF 表单里每个字段的名字、类型、已填的值导成一张表（xlsx）。

    拿这张表改完「当前值」，就能用「表单批量填充」灌回一份份 PDF——这两支是一对。"""
    import pandas as pd

    q = in_path(path, root)
    rows = _pdf_form_fields(path, root)
    if not rows:
        raise RuntimeError("这份 PDF 没有表单（是普通 PDF 或扫描件）")
    df = pd.DataFrame([{"字段": n, "类型": t, "当前值": v} for n, t, v in rows])
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_表单数据.xlsx" % q.stem)
    return _write_table(df, _avoid_clobber(target, [path]), root, sheet_name="表单字段")


def _cell_text(v) -> str:
    """表格里的一格 → 文字。**浮点整数去掉小数点**（1234.0 填进表单里很难看）。

    ⚠️ 空格子在 pandas 里是 `NaN`，它 `str()` 出来是字面的 "nan"——真填进去就成了
       「nan」这四个字母。所以 NaN 一律当空。"""
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return ""
    if isinstance(v, float):
        return str(int(v)) if v.is_integer() else ("%g" % v)
    return str(v).strip()


_FORM_TRUE = ("1", "true", "yes", "y", "是", "有", "√", "✓", "on", "勾选", "选中")


def _pdf_btn_on(f) -> str:
    """勾选框「选中」那一档的状态名（通常是 Yes，但要以它自己 `AP/N` 里的键为准）。"""
    try:
        n = f.get(pj.Name.AP, {}).get(pj.Name.N)
        for k in (n.keys() if hasattr(n, "keys") else []):
            if str(k) != "Off":
                return str(k)
    except Exception:                                  # noqa: BLE001
        pass
    return "Yes"


def _pdf_fill_one(f, text: str) -> None:
    """把一个格子的值灌进字段（勾选框认「是/否」那种写法，其余一律按文字写）。"""
    if _val_text(f.get(pj.Name.FT)) == "Btn":
        on = _pdf_btn_on(f)
        want = str(text).strip().lower()
        f[pj.Name.V] = pj.Name("/" + (on if want in _FORM_TRUE else "Off"))
        return
    f[pj.Name.V] = str(text)


def pdf_form_import(paths, *, name_col=None, out_dir=None, root: str | None = None) -> list:
    """**表单批量填充**：先选**模板 PDF**，再选**数据表**（xlsx / csv，首行是字段名），
    一行数据出一份填好的 PDF，落在模板旁边。

    `name_col` 给一列名就用那一列的值当文件名（不给就按序号）。要合成一份，
    填完再用「合并 PDF」那一支。"""
    if not paths or len(paths) < 2:
        raise RuntimeError("要两份文件：先**模板 PDF**，再**数据表**（xlsx / csv）")
    tpl, table = paths[0], paths[1]
    tq = in_path(tpl, root)
    if tq.suffix.lower() != ".pdf":
        raise RuntimeError("第一份要是**模板 PDF**（现在是 %s）" % tq.suffix)
    fields = _pdf_form_fields(tpl, root)
    if not fields:
        raise RuntimeError("模板 PDF 里没有表单（是普通 PDF 或扫描件）")
    names = {n for n, _t, _v in fields}
    _rq, df = _read_table(table, root=root)
    use = [(c, str(c)) for c in df.columns if str(c) in names]
    if not use:
        raise RuntimeError("数据表的表头跟表单字段名一个都对不上（表单里是：%s）"
                           % "、".join(sorted(names)[:20]))
    _cap_outputs(len(df), "逐行填表")
    ncol = next((c for c in df.columns if str(c) == str(name_col)), None) if name_col else None
    dest = pathlib.Path(str(out_dir)) if out_dir else tq.parent
    made = []
    for i, (_idx, row) in enumerate(df.iterrows(), start=1):
        pdf = pj.open(str(tq))
        try:
            acro = pdf.Root.get(pj.Name.AcroForm)
            fmap = _pdf_form_map(acro) if acro is not None else {}
            hit = 0
            for col, name in use:
                text = _cell_text(row[col])
                if not text:
                    continue
                f = fmap.get(name)
                if f is None:
                    continue
                _pdf_fill_one(f, text)
                hit += 1
            if not hit:
                continue                               # 这一行一个能填的值都没有：不产空文件
            label = _cell_text(row[ncol]) if ncol is not None else ""
            stem = _safe_name("%s_%s" % (tq.stem, label), tq.stem) if label else "%s_%03d" % (tq.stem, i)
            dst = out_path(_avoid_clobber(dest / ("%s.pdf" % stem), [tpl, table]), root)
            made.append(save_pdf(pdf, dst, root))
        finally:
            pdf.close()
    if not made:
        raise RuntimeError("数据表里没有一行有可填的值")
    return made


def pdf_extract_tables(path, *, pages=None, out=None, root: str | None = None) -> str:
    """**提取表格 → Excel**：每一张表一个工作表（走 pdfplumber，规则表格认得很准）。

    没画线的表格靠**文字对齐**猜（pdfplumber 自己的策略），版面太花的可能认不出来——
    那种情况它会明确说「没找到表格」，不会给一份空表。"""
    import pdfplumber
    import pandas as pd

    q = in_path(path, root)
    sheets = {}
    with pdfplumber.open(str(q)) as pdf:
        picks = parse_pages(pages, len(pdf.pages), "pages")
        for i in picks:
            for j, table in enumerate(pdf.pages[i].extract_tables() or [], start=1):
                rows = [[("" if c is None else str(c).replace("\n", " ").strip()) for c in r] for r in table]
                if len(rows) < 2:
                    continue
                head, body = rows[0], rows[1:]
                width = max(len(r) for r in rows)
                head = head + [""] * (width - len(head))
                body = [r + [""] * (width - len(r)) for r in body]
                sheets["P%d表%d" % (i + 1, j)] = pd.DataFrame(body, columns=head)
    if not sheets:
        raise RuntimeError("这份 PDF 里没找到表格（没画线的表要版面很规整才认得出来）")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_表格.xlsx" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    with pd.ExcelWriter(str(dst), engine="openpyxl") as w:
        for name, df in sheets.items():
            df.to_excel(w, index=False, sheet_name=_safe_name(name, "表")[:31])
    return str(dst)


def pdf_header_footer(path, *, header=None, footer=None, size=10, out=None, root: str | None = None) -> str:
    """**页眉 / 页脚文字**（中文可以，走的是贴透明图片那条路——pikepdf 写不了中文矢量字）。

    ⚠️ 两条与**清晰度 / 体积**有关的规矩（2026-10-04 修「文本很虚」）：
      1. 位图**超采样** `_TEXT_DPI_SCALE` 倍再缩回去贴。以前按 1px = 1pt 贴（=72dpi），
         屏幕上一放大、或者拿去打印（300dpi）就明显发虚；
      2. 每段文字**只渲一次、只嵌一份 XObject**，所有页共用（原来是逐页渲、逐页嵌——
         页数一多文件就爆，这也是能放心抬倍率的前提）。"""
    if not header and not footer:
        raise RuntimeError("至少要给页眉或页脚")
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        marks = []
        if header:
            im = _render_text_png(str(header), size=size)
            marks.append(("top-center", "HFh", im))
        if footer:
            im = _render_text_png(str(footer), size=size)
            marks.append(("bottom-center", "HFf", im))
        # XObject 只建一次：多页引用的是同一份流
        marks = [(at, name, im, _image_xobject(pdf, im)) for at, name, im in marks]
        for page in pdf.pages:
            for at, name, im, xo in marks:
                _stamp_image(pdf, page, im, xo, at=at, name=name)
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_页眉页脚.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_bates(path, *, prefix="DOC", start=1, digits=6, size=9, out=None, root: str | None = None) -> str:
    """**贝茨编号**（Bates）：每页右下角一个「前缀 + 递增号」，法律/审计卷宗用。

    只有字母数字，所以直接用 base14 字体——不用嵌字体。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        n = int(start or 1)
        for page in pdf.pages:
            label = "%s%s" % (prefix or "", str(n).zfill(max(1, int(digits or 6))))
            x0, y0, w, h = _page_box(page)
            _add_font(page, pdf, "BT", "Helvetica")
            _draw(pdf, page, ("q BT /BT %.1f Tf 0.25 g %.2f %.2f Td (%s) Tj ET Q\n"
                              % (float(size or 9), x0 + w - len(label) * float(size or 9) * 0.55 - 20,
                                 y0 + 16, label)).encode())
            n += 1
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_贝茨.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


def pdf_extract_attachments(path, *, out_dir=None, root: str | None = None) -> list:
    """把 PDF 里**内嵌的附件**抠出来（发票、原始表格这类常被塞在 PDF 里）。"""
    q = in_path(path, root)
    pdf = pj.open(str(q))
    base = _default_dir(q, out_dir)
    outs = []
    try:
        names = pdf.Root.get(pj.Name.Names)
        embedded = names.get(pj.Name.EmbeddedFiles) if names is not None else None
        if embedded is None:
            raise RuntimeError("这份 PDF 里没有内嵌附件")
        entries = embedded.get(pj.Name.Names) or []
        # /Names 是 [名字 文件规格 名字 文件规格 …] 交错排列
        for i in range(0, len(entries) - 1, 2):
            spec = entries[i + 1].get(pj.Name.EF)
            if spec is None:
                continue
            stream = spec.get(pj.Name.F) or spec.get(pj.Name.UF)
            if stream is None:
                continue
            name = _safe_name(str(entries[i]), "附件")
            if not pathlib.Path(name).suffix:
                name += pathlib.Path(str(stream.get(pj.Name.F) or "")).suffix or ".bin"
            target = base / ("%s_%s" % (q.stem, name))
            dst = out_path(_avoid_clobber(target, [path]), root)
            dst.write_bytes(bytes(stream.read_bytes()))
            outs.append(str(dst))
        if not outs:
            raise RuntimeError("这份 PDF 里没有内嵌附件")
        _cap_outputs(len(outs), "这次提取")
        return outs
    finally:
        pdf.close()


def pdf_to_markdown(path, *, out=None, root: str | None = None) -> str:
    """**PDF → Markdown**（粗版）：一页一节，段落照搬文本层。

    ⚠️ 只搬文字——**版式、分栏、图片都不还原**。要保版式那是 PDF→Word 那种活（我们不做）。"""
    from pypdf import PdfReader

    q = in_path(path, root)
    reader = PdfReader(str(q))
    parts = []
    for i, page in enumerate(reader.pages, start=1):
        raw = (page.extract_text() or "").strip()
        if not raw:
            continue
        parts.append("## 第 %d 页\n" % i)
        for para in re.split(r"\n\s*\n", raw):
            text = re.sub(r"\s*\n\s*", " ", para).strip()
            if text:
                parts.append(text + "\n")
    if not parts:
        raise RuntimeError("这份 PDF 没有文本层（扫描件），转不出 Markdown——先做 OCR")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.md" % q.stem)
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_text("\n".join(parts).strip() + "\n", encoding="utf-8")
    return str(dst)


def pdf_extract_links(path, *, out=None, root: str | None = None) -> str:
    """**提取超链接**：把每页上的链接（显示文字 + 目标网址）导成一张表。"""
    import pandas as pd

    q = in_path(path, root)
    pdf = pj.open(str(q))
    rows = []
    try:
        for i, page in enumerate(pdf.pages, start=1):
            annots = page.obj.get(pj.Name.Annots) or []
            for a in annots:
                act = a.get(pj.Name.A)
                if act is None or act.get(pj.Name.S) != pj.Name.URI:
                    continue
                rect = [round(float(v)) for v in (a.get(pj.Name.Rect) or [0, 0, 0, 0])]
                rows.append({"页": i, "链接": str(act.get(pj.Name.URI) or ""),
                             "位置": "x=%d y=%d" % (rect[0], rect[1])})
    finally:
        pdf.close()
    if not rows:
        raise RuntimeError("这份 PDF 里没有超链接")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_链接.xlsx" % q.stem)
    return _write_table(pd.DataFrame(rows), _avoid_clobber(target, [path]), root, sheet_name="链接")


def pdf_merge_keep_bookmarks(paths, *, out=None, root: str | None = None) -> str:
    """**合并并保留书签**：普通合并会把各份的大纲丢掉，这一支给每份建一个顶层书签。

    （不做「把各份的多级大纲原样接起来」——那要处理跨文档的命名目标，收益不抵复杂度。）"""
    if not paths or len(paths) < 2:
        raise RuntimeError("这一支要选两份以上")
    books = []
    try:
        for p in paths:
            books.append(pj.open(str(in_path(p, root))))
        outpdf = pj.new()
        marks = []
        for b in books:
            start = len(outpdf.pages)
            for page in b.pages:
                outpdf.pages.append(page)
            marks.append((pathlib.Path(str(b.filename)).stem, start))
        with outpdf.open_outline() as oc:
            oc.root.clear()
            for title, idx in marks:
                oc.root.append(pj.OutlineItem(title, idx))
        target = pathlib.Path(str(out)) if out else pathlib.Path(str(paths[0])).parent / (
            "%s_合并带书签.pdf" % pathlib.Path(str(paths[0])).stem)
        return save_pdf(outpdf, _avoid_clobber(target, list(paths)), root)
    finally:
        for b in books:
            b.close()


def pdf_annotate(path, *, text=None, page=1, x=40, y=40, out=None, root: str | None = None) -> str:
    """**加批注**（便签）：在第 N 页的 (x, y) 处贴一条可展开的注释（pt，相对左下角）。"""
    if not text:
        raise RuntimeError("要给批注内容（text=…）")
    q = in_path(path, root)
    pdf = pj.open(str(q))
    try:
        idx = int(page or 1) - 1
        if not 0 <= idx < len(pdf.pages):
            raise RuntimeError("没有第 %s 页（这份 PDF 共 %d 页）" % (page, len(pdf.pages)))
        pg = pdf.pages[idx]
        annot = pdf.make_indirect(pj.Dictionary(
            Type=pj.Name.Annot, Subtype=pj.Name.Text,
            Rect=pj.Array([float(x or 40), float(y or 40), float(x or 40) + 20, float(y or 40) + 20]),
            Contents=str(text), T="GongWeiDaZi", Name=pj.Name.Comment,
            F=4, C=pj.Array([1.0, 0.85, 0.2])))
        annots = pg.obj.get(pj.Name.Annots)
        if annots is None:
            pg.obj[pj.Name.Annots] = pdf.make_indirect(pj.Array([annot]))
        else:
            annots.append(annot)
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_批注.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [path]), root)
    finally:
        pdf.close()


# ---------------------------------------------------------------------------
# Excel 第二批：图表 / 透视 / 条件格式 / 版式与打印 / 批注 / 校验 / 编码
#
# 这一族全是 openpyxl 的「写格式」能力（前面那批只管数据，不管长相）。三条规矩：
#   ① 写之前**先把工作表读出来**（`load_workbook` 保格式），别用 pandas 重建——重建等于把
#      用户原有的格式、合并、批注全抹了；
#   ② 改的是**新文件**，源文件一个字节不动（与全族一致）；
#   ③ 「按格式筛选」「条件格式」这类要读 `fill.start_color` 的，**认不出来就明说**——
#      颜色在 xlsx 里有 rgb/theme/indexed 三种写法，认不了就别假装筛过了。
# ---------------------------------------------------------------------------

def _book_open(path, root=None, data_only=False):
    import openpyxl

    q = in_path(path, root)
    # ⚠️ 先说人话：给一支吃表格的工具喂了图片时，openpyxl 会抛一句
    #    「openpyxl does not support .png file format, please …」直接上屏（全量走查抓到的）。
    if q.suffix.lower() not in (".xlsx", ".xlsm", ".xltx", ".xltm"):
        raise RuntimeError("这一支只吃 .xlsx / .xlsm（现在是 %s）" % q.suffix)
    return q, openpyxl.load_workbook(str(q), data_only=data_only)


def _book_save(q, wb, sources, root, suffix=".xlsx"):
    target = pathlib.Path(str(q)).parent / ("%s%s" % (pathlib.Path(str(q)).stem, suffix))
    dst = out_path(_avoid_clobber(target, sources), root)
    wb.save(str(dst))
    return str(dst)


_CHART_KINDS = ("bar", "column", "line", "pie", "scatter", "area")


def xlsx_chart(path, *, kind="column", sheet=None, head=1, out=None, root: str | None = None) -> str:
    """**插入图表**：把指定工作表的第一行当表头、第一列当分类，其余列各一条数据系列。

    `kind`：column（柱）/ bar（条）/ line（折线）/ pie（饼）/ scatter（散点）/ area（面积）。"""
    from openpyxl.chart import AreaChart, BarChart, LineChart, PieChart, Reference, ScatterChart

    if kind not in _CHART_KINDS:
        raise RuntimeError("kind 只能是 %s（现在是 %s）" % ("、".join(_CHART_KINDS), kind))
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    if ws.max_row < 2 or ws.max_column < 2:
        raise RuntimeError("这张表至少要有表头 + 一行数据 + 两列，才画得出图")
    cls = {"column": BarChart, "bar": BarChart, "line": LineChart, "pie": PieChart,
           "scatter": ScatterChart, "area": AreaChart}[kind]
    chart = cls()
    chart.title = "%s 图" % ws.title
    data = Reference(ws, min_col=2, max_col=ws.max_column, min_row=int(head or 1), max_row=ws.max_row)
    cats = Reference(ws, min_col=1, min_row=int(head or 1) + 1, max_row=ws.max_row)
    chart.add_data(data, titles_from_data=True)
    chart.set_categories(cats)
    if kind == "bar":
        chart.type = "bar"
    if kind in ("line", "scatter"):
        chart.style = 12
    ws.add_chart(chart, "H2")
    return _book_save(q, wb, [path], root)


def xlsx_pivot(path, *, index=None, columns=None, values=None, agg="sum", sheet=None,
               out=None, root: str | None = None) -> str:
    """**数据透视**：把明细汇总成一张交叉表（写进新工作表）。

    `index` 行、`columns` 列、`values` 要汇总的列、`agg` 求和/计数/平均。"""
    import pandas as pd

    q, df = _read_table(path, sheet, root)
    idx = [x.strip() for x in str(index or "").split(",") if x.strip()]
    cols = [x.strip() for x in str(columns or "").split(",") if x.strip()]
    vals = [x.strip() for x in str(values or "").split(",") if x.strip()]
    if not idx:
        raise RuntimeError("要指名按哪列做行（index=列名）")
    if not vals:
        raise RuntimeError("要指名汇总哪列（values=列名）")
    if agg not in ("sum", "count", "mean", "max", "min"):
        raise RuntimeError("agg 只能是 sum / count / mean / max / min（现在是 %s）" % agg)
    have = [str(c) for c in df.columns]
    missing = [x for x in idx + cols + vals if x not in have]
    if missing:
        raise RuntimeError("这份表里没有这些列：%s（它有：%s）" % ("、".join(missing), "、".join(have)))
    table = pd.pivot_table(df, index=idx, columns=cols or None, values=vals, aggfunc=agg,
                           fill_value=0, observed=False)
    q2, wb = _book_open(path, root)
    name = _safe_name("透视", "透视")[:31]
    if name in wb.sheetnames:
        del wb[name]
    ws = wb.create_sheet(name)
    flat = table.reset_index()
    ws.append([str(c) for c in flat.columns])
    for row in flat.itertuples(index=False):
        ws.append([None if (v is None or (isinstance(v, float) and v != v)) else v for v in row])
    return _book_save(q2, wb, [path], root)


def xlsx_conditional_format(path, *, kind="duplicates", column=None, sheet=None,
                            out=None, root: str | None = None) -> str:
    """**条件格式**：`duplicates` 高亮重复值 / `color-scale` 色阶 / `data-bar` 数据条 / `top10` 前 10。

    不给 `column` 就按整张已用区域来（第一行当表头）。"""
    from openpyxl.formatting.rule import ColorScaleRule, DataBarRule, FormulaRule

    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    if ws.max_row < 2:
        raise RuntimeError("这张表没有数据行，没什么可标的")
    if column:
        col_idx = None
        for c in range(1, ws.max_column + 1):
            if str(ws.cell(1, c).value or "") == str(column):
                col_idx = c
                break
        if col_idx is None:
            raise RuntimeError("这份表里没有「%s」这一列" % column)
        rng = "%s2:%s%d" % (ws.cell(1, col_idx).column_letter, ws.cell(1, col_idx).column_letter, ws.max_row)
    else:
        rng = "A1:%s%d" % (ws.cell(1, ws.max_column).column_letter, ws.max_row)
    if kind == "duplicates":
        # 高亮重复值：范围用**绝对引用**、比较格用相对引用（Excel 的公式是相对区域左上角算的）
        from openpyxl.styles import PatternFill

        a, b = rng.split(":")
        col = re.sub(r"\d", "", a)
        r1, r2 = int(re.sub(r"\D", "", a)), int(re.sub(r"\D", "", b))
        rule = "COUNTIF($%s$%d:$%s$%d,%s%d)>1" % (col, r1, col, r2, col, r1)
        ws.conditional_formatting.add(rng, FormulaRule(
            formula=[rule], fill=PatternFill(start_color="FFFFC7CE", end_color="FFFFC7CE")))
    elif kind == "color-scale":
        ws.conditional_formatting.add(rng, ColorScaleRule(
            start_type="min", start_color="FFF8696B", mid_type="percentile", mid_value=50, mid_color="FFFFEB84",
            end_type="max", end_color="FF63BE7B"))
    elif kind == "data-bar":
        ws.conditional_formatting.add(rng, DataBarRule(start_type="min", end_type="max", color="FF638EC6"))
    elif kind == "top10":
        # ⚠️ `DifferentialStyle` 在 `openpyxl.styles.differential` 里，**不在 `openpyxl.styles` 下**
        from openpyxl.formatting.rule import Rule
        from openpyxl.styles import PatternFill
        from openpyxl.styles.differential import DifferentialStyle

        ws.conditional_formatting.add(rng, Rule(
            type="top10", rank=10,
            dxf=DifferentialStyle(fill=PatternFill(start_color="FFC6EFCE", end_color="FFC6EFCE"))))
    else:
        raise RuntimeError("kind 只能是 duplicates / color-scale / data-bar / top10（现在是 %s）" % kind)
    return _book_save(q, wb, [path], root)


def xlsx_layout(path, *, freeze=None, autofit=True, merge=None, sheet=None, out=None,
                root: str | None = None) -> str:
    """**版式**：`freeze` 冻结到哪一行（如 `A2` 冻首行 / `B2` 冻首行首列）、`autofit` 列宽自适应、
    `merge` 合并一个区域（如 `A1:D1`）。**不重建表**，只在不改变数据的前提下改长相。"""
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    hit = 0
    if freeze:
        ws.freeze_panes = str(freeze)
        hit += 1
    if merge:
        try:
            ws.merge_cells(str(merge))
        except Exception as e:                                 # noqa: BLE001
            raise RuntimeError("合并 %s 失败：%s" % (merge, str(e)[:60]))
        hit += 1
    if autofit:
        for col in ws.columns:
            width = 8
            letter = None
            for cell in col:
                letter = letter or cell.column_letter
                v = cell.value
                if v is None:
                    continue
                # 中文按 2 个字符宽算（Excel 里就是这样）
                text = str(v)
                w = sum(2 if ord(ch) > 127 else 1 for ch in text) + 2
                width = max(width, min(60, w))
            if letter:
                ws.column_dimensions[letter].width = width
        hit += 1
    if hit == 0:
        raise RuntimeError("三样都没给（冻结 / 自适应列宽 / 合并）")
    return _book_save(q, wb, [path], root)


_NUM_FORMATS = {
    "percent": "0.00%", "currency-cny": '¥#,##0.00', "currency-usd": '$#,##0.00',
    "thousands": "#,##0.00", "integer": "0", "date": "yyyy-mm-dd", "datetime": "yyyy-mm-dd hh:mm:ss",
    "text": "@",
}


def xlsx_number_format(path, *, column=None, fmt="thousands", sheet=None, out=None,
                       root: str | None = None) -> str:
    """**数字格式**：把某一列套上格式（百分比 / 货币 / 千分位 / 日期 / 文本）。

    ⚠️ 格式是**显示**，不改数值本身——「转文本」那是另一支（`数值文本互转`）。"""
    if not column:
        raise RuntimeError("要指名哪一列（column=列名）")
    if fmt not in _NUM_FORMATS:
        raise RuntimeError("fmt 只能是 %s（现在是 %s）" % ("、".join(_NUM_FORMATS), fmt))
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    idx = None
    for c in range(1, ws.max_column + 1):
        if str(ws.cell(1, c).value or "") == str(column):
            idx = c
            break
    if idx is None:
        raise RuntimeError("这份表里没有「%s」这一列" % column)
    for r in range(2, ws.max_row + 1):
        ws.cell(r, idx).number_format = _NUM_FORMATS[fmt]
    return _book_save(q, wb, [path], root)


def xlsx_print_setup(path, *, orientation="landscape", fit_one_page=True, margin=1.5,
                     repeat_header=True, sheet=None, out=None, root: str | None = None) -> str:
    """**打印设置**：横向、缩放到一页宽、页边距（厘米）、首行重复打印。"""
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    if orientation not in ("portrait", "landscape"):
        raise RuntimeError("orientation 只能是 portrait 或 landscape（现在是 %s）" % orientation)
    ws.page_setup.orientation = orientation
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    if fit_one_page:
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
    m = float(margin if margin is not None else 1.5)
    if not 0 <= m <= 10:
        raise RuntimeError("页边距要在 0…10 厘米之间（现在是 %s）" % margin)
    ws.page_margins.left = ws.page_margins.right = m / 2.54
    ws.page_margins.top = ws.page_margins.bottom = m / 2.54
    if repeat_header and ws.max_column:
        ws.print_title_rows = "1:1"
    return _book_save(q, wb, [path], root)


def xlsx_header_footer(path, *, header=None, footer=None, sheet=None, out=None,
                       root: str | None = None) -> str:
    """**页眉页脚**：Excel 自己的页眉页脚（打印与导出 PDF 都带着）。支持 `&P` 页码这类代码。"""
    if not header and not footer:
        raise RuntimeError("至少要给页眉或页脚")
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    if header:
        ws.oddHeader.center.text = str(header)
    if footer:
        ws.oddFooter.center.text = str(footer)
    return _book_save(q, wb, [path], root)


def xlsx_comments(path, *, action="read", cell=None, text=None, author="GongWeiDaZi",
                  sheet=None, out=None, root: str | None = None) -> dict:
    """**单元格批注**：`read` 把批注读出来（不产文件）/ `write` 给指定单元格写一条。"""
    from openpyxl.comments import Comment

    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    if action == "read":
        found = {}
        for row in ws.iter_rows():
            for c in row:
                if c.comment is not None:
                    found[c.coordinate] = str(c.comment.text or "").replace("\n", " ")[:120]
        if not found:
            raise RuntimeError("这张表里没有批注")
        return {"file": q.name, "count": len(found), "comments": found}
    if action == "write":
        if not cell or not text:
            raise RuntimeError("write 要给 cell=A1 和 text=…")
        try:
            ws[str(cell)].comment = Comment(str(text), str(author or "GongWeiDaZi"))
        except Exception as e:                                 # noqa: BLE001
            raise RuntimeError("单元格坐标看不懂：%s" % cell) from e
        return {"file": _book_save(q, wb, [path], root), "cell": str(cell)}
    raise RuntimeError("action 只能是 read 或 write（现在是 %s）" % action)


def xlsx_add_hyperlinks(path, *, column=None, template="{值}", sheet=None, out=None,
                        root: str | None = None) -> str:
    """**给一列加超链接**：`template` 里的 `{值}` 换成那格的文字（如 `https://x.com/u/{值}`）。"""
    if not column:
        raise RuntimeError("要指名哪一列（column=列名）")
    if "{值}" not in str(template):
        raise RuntimeError("template 里要带 `{值}`（它会被换成单元格的内容）")
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    idx = next((c for c in range(1, ws.max_column + 1) if str(ws.cell(1, c).value or "") == str(column)), None)
    if idx is None:
        raise RuntimeError("这份表里没有「%s」这一列" % column)
    n = 0
    for r in range(2, ws.max_row + 1):
        cell = ws.cell(r, idx)
        if cell.value in (None, ""):
            continue
        cell.hyperlink = str(template).replace("{值}", str(cell.value))
        cell.style = "Hyperlink"
        n += 1
    if n == 0:
        raise RuntimeError("「%s」这一列没有可做链接的值" % column)
    return _book_save(q, wb, [path], root)


def xlsx_insert_image(path, *, image=None, cell="A1", width_cm=4.0, sheet=None, out=None,
                      root: str | None = None) -> str:
    """**插图片**到工作表里（logo、二维码、图章）。`cell` 是左上角锚点。"""
    from openpyxl.drawing.image import Image as XLImage
    from openpyxl.utils import column_index_from_string

    if not image:
        raise RuntimeError("要给图片路径（image=…）")
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    im = in_path(image, root)
    try:
        from PIL import Image as PILImage

        with PILImage.open(str(im)) as p:
            ratio = p.height / max(p.width, 1)
    except Exception as e:                                     # noqa: BLE001
        raise RuntimeError("这张图打不开：%s" % str(e)[:60])
    xl = XLImage(str(im))
    w_cm = max(0.5, float(width_cm or 4.0))
    xl.width = int(w_cm * 37.8)
    xl.height = int(xl.width * ratio)
    try:
        column_index_from_string(re.sub(r"[^A-Za-z]", "", str(cell)))
    except Exception as e:                                     # noqa: BLE001
        raise RuntimeError("单元格坐标看不懂：%s" % cell) from e
    ws.add_image(xl, str(cell))
    return _book_save(q, wb, [path], root)


def xlsx_validation(path, *, column=None, options=None, cell_range=None, sheet=None,
                    out=None, root: str | None = None) -> str:
    """**数据验证（下拉列表）**：给一列挂上可选值——填表时只能从下拉里挑。"""
    from openpyxl.worksheet.datavalidation import DataValidation

    if not column and not cell_range:
        raise RuntimeError("要指名哪一列（column=列名）或直接给 cell_range=A2:A100")
    picks = [x.strip() for x in re.split(r"[,，]", str(options or "")) if x.strip()]
    if len(picks) < 2:
        raise RuntimeError("至少给两个可选值（options=甲,乙）")
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    if cell_range:
        rng = str(cell_range)
    else:
        idx = next((c for c in range(1, ws.max_column + 1) if str(ws.cell(1, c).value or "") == str(column)), None)
        if idx is None:
            raise RuntimeError("这份表里没有「%s」这一列" % column)
        letter = ws.cell(1, idx).column_letter
        rng = "%s2:%s%d" % (letter, letter, max(2, ws.max_row))
    dv = DataValidation(type="list", formula1='"%s"' % ",".join(picks), allow_blank=True, showDropDown=False)
    dv.error = "只能从下拉里选"
    dv.errorTitle = "值不在列表里"
    ws.add_data_validation(dv)
    dv.add(rng)
    return _book_save(q, wb, [path], root)


def xlsx_protect(path, *, password=None, unlock_cells=None, sheet=None, out=None,
                 root: str | None = None) -> str:
    """**工作表保护**：锁住整张表（可留几个格子给别人填，如 `B2:B20`）。

    ⚠️ 这是 Excel 的**编辑保护**，不是文件加密——真想不让人打开，用「加密」那一支（PDF 有，
    Office 文件级别加密 xlsx 这条路不做）。"""
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    if unlock_cells:
        from openpyxl.styles import Protection

        for row in ws[str(unlock_cells)]:
            cells = row if isinstance(row, tuple) else (row,)
            for c in cells:
                c.protection = Protection(locked=False)
    ws.protection.sheet = True
    if password:
        ws.protection.password = str(password)
    return _book_save(q, wb, [path], root)


def xlsx_unprotect(path, *, out=None, root: str | None = None) -> str:
    """**撤掉保护**：工作表保护与工作簿结构保护一起撤。

    ⚠️ **口令忘了也能撤**——Excel 这一层「保护」本来就只是防误改，不是加密
    （文件级加密这一层不做，见「工作表保护」那一支的说明）。"""
    from openpyxl.workbook.protection import WorkbookProtection
    from openpyxl.worksheet.protection import SheetProtection

    q, wb = _book_open(path, root)
    hit = 0
    for ws in wb.worksheets:
        p = ws.protection
        if p.sheet or p.password or p.hashValue:
            ws.protection = SheetProtection()
            hit += 1
    sec = wb.security
    if sec is not None and (sec.lockStructure or sec.lockWindows or sec.workbookPassword
                            or sec.revisionsPassword or sec.workbookHashValue):
        wb.security = WorkbookProtection()
        hit += 1
    if not hit:
        raise RuntimeError("这份工作簿没有被保护")
    return _book_save(q, wb, [path], root)


_ENCODINGS = ("utf-8", "utf-8-sig", "gbk", "gb18030", "big5", "utf-16", "latin-1")


def text_encoding(path, *, to="utf-8-sig", frm=None, out=None, root: str | None = None) -> str:
    """**文本编码转换**：把 CSV/TXT 从一种编码换成另一种（`frm` 不给就**自动猜**）。

    国内最常见的一步：别人给的 GBK 表格打开是乱码 → 转成 UTF-8（带 BOM，Excel 直接开）。"""
    dst_enc = str(to or "").lower()
    if dst_enc not in _ENCODINGS:
        raise RuntimeError("to 只能是 %s（现在是 %s）" % ("、".join(_ENCODINGS), to))
    q = in_path(path, root)
    raw = q.read_bytes()
    src_enc = str(frm or "").lower() if frm else None
    if src_enc and src_enc not in _ENCODINGS:
        raise RuntimeError("frm 只能是 %s（现在是 %s）" % ("、".join(_ENCODINGS), frm))
    if not src_enc:
        # 先看 BOM，再逐个试（能整段解码成功的才算）
        if raw.startswith(b"\xef\xbb\xbf"):
            src_enc = "utf-8-sig"
        elif raw.startswith((b"\xff\xfe", b"\xfe\xff")):
            src_enc = "utf-16"
        else:
            for cand in ("utf-8", "gb18030", "big5"):
                try:
                    raw.decode(cand)
                    src_enc = cand
                    break
                except UnicodeDecodeError:
                    continue
            if not src_enc:
                raise RuntimeError("猜不出这份文本是什么编码——用 frm= 明确给一个")
    try:
        text = raw.decode(src_enc)
    except UnicodeDecodeError as e:
        raise RuntimeError("按 %s 解不开（第 %d 字节处）——换一个编码再试" % (src_enc, e.start))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%s%s" % (q.stem, dst_enc.replace("utf-8", "utf8"), q.suffix))
    dst = out_path(_avoid_clobber(target, [path]), root)
    dst.write_bytes(text.encode(dst_enc, errors="replace"))
    return str(dst)


def xlsx_id_card(path, *, column=None, sheet=None, out=None, root: str | None = None) -> str:
    """**身份证解析**：从一列身份证号里拆出**出生日期 / 性别 / 年龄 / 校验位对不对**，
    各写成一列追在后面（国内做名单核对的第一步）。"""
    import datetime as _dt

    import pandas as pd

    if not column:
        raise RuntimeError("要指名哪一列（column=列名）")
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    c = cols[0]
    weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
    checks = "10X98765432"
    born, sex, age, ok = [], [], [], []
    today = _dt.date.today()
    bad = 0
    for v in df[c].tolist():
        s = re.sub(r"\s", "", _plain(v)).upper()
        if not re.fullmatch(r"\d{17}[\dX]", s):
            bad += 1
            born.append(None); sex.append(None); age.append(None); ok.append(False)
            continue
        try:
            b = _dt.date(int(s[6:10]), int(s[10:12]), int(s[12:14]))
        except ValueError:
            bad += 1
            born.append(None); sex.append(None); age.append(None); ok.append(False)
            continue
        born.append(b.isoformat())
        sex.append("男" if int(s[16]) % 2 else "女")
        age.append(today.year - b.year - ((today.month, today.day) < (b.month, b.day)))
        total = sum(int(s[i]) * weights[i] for i in range(17))
        ok.append(checks[total % 11] == s[17])
    if bad == len(df):
        raise RuntimeError("「%s」这一列里没有一条像身份证号（18 位，最后一位可以是 X）" % c)
    df[c + "_出生日期"] = born
    df[c + "_性别"] = sex
    df[c + "_年龄"] = age
    df[c + "_校验"] = ["对" if x else "错" for x in ok]
    return _table_out(q, df, [path], root)


def xlsx_check_code(path, *, column=None, kind="uscc", sheet=None, out=None,
                    root: str | None = None) -> str:
    """**校验位核验**：`uscc` 统一社会信用代码（GB 32100）/ `bankcard` 银行卡（Luhn）。

    追一列「校验」，把算出来的结果写清楚——**不改原值**（对错由用户判）。"""
    import pandas as pd

    if not column:
        raise RuntimeError("要指名哪一列（column=列名）")
    if kind not in ("uscc", "bankcard"):
        raise RuntimeError("kind 只能是 uscc 或 bankcard（现在是 %s）" % kind)
    q, df = _read_table(path, sheet, root)
    cols = _as_columns(df, column)
    c = cols[0]
    USCC_CHARS = "0123456789ABCDEFGHJKLMNPQRTUWXY"
    USCC_W = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28, 14]

    def check_uscc(s: str) -> str:
        s = re.sub(r"\s", "", s).upper()
        if not re.fullmatch(r"[0-9A-HJ-NPQRTUWXY]{18}", s):
            return "格式不对"
        try:
            total = sum(USCC_CHARS.index(s[i]) * USCC_W[i] for i in range(17))
        except ValueError:
            return "格式不对"
        return "对" if USCC_CHARS[(31 - total % 31) % 31] == s[17] else "错"

    def check_luhn(s: str) -> str:
        s = re.sub(r"\D", "", s)
        if not 12 <= len(s) <= 19:
            return "格式不对"
        total, alt = 0, False
        for ch in reversed(s):
            d = int(ch)
            if alt:
                d *= 2
                if d > 9:
                    d -= 9
            total += d
            alt = not alt
        return "对" if total % 10 == 0 else "错"

    fn = check_uscc if kind == "uscc" else check_luhn
    results = [fn(_plain(v)) for v in df[c].tolist()]
    if all(r == "格式不对" for r in results):
        raise RuntimeError("「%s」这一列里没有一条像%s" % (c, "统一社会信用代码" if kind == "uscc" else "银行卡号"))
    df[c + "_校验"] = results
    return _table_out(q, df, [path], root)


def xlsx_filter_by_color(path, *, column=None, color=None, sheet=None, out=None,
                         root: str | None = None) -> str:
    """**按单元格底色筛选**：留下某一列里底色是 `color`（如 `FFFF00`）的那些行。

    ⚠️ 颜色在 xlsx 里有 rgb / theme / indexed 三种写法，**认不出来的直接跳过并在结果里报数**；
    一条都没匹配上就明确报错，不给你一份空表。"""
    import pandas as pd

    if not column:
        raise RuntimeError("要指名看哪一列的颜色（column=列名）")
    if not color:
        raise RuntimeError("要给颜色（color=FFFF00，六位十六进制）")
    want = str(color).lstrip("#").upper()
    if len(want) != 6:
        raise RuntimeError("颜色要写成六位十六进制（如 FFFF00）")
    q, wb = _book_open(path, root)
    ws = wb[sheet] if sheet and sheet in wb.sheetnames else wb[wb.sheetnames[0]]
    idx = next((c for c in range(1, ws.max_column + 1) if str(ws.cell(1, c).value or "") == str(column)), None)
    if idx is None:
        raise RuntimeError("这份表里没有「%s」这一列" % column)
    headers = [ws.cell(1, c).value for c in range(1, ws.max_column + 1)]
    kept, unknown = [], 0
    for r in range(2, ws.max_row + 1):
        cell = ws.cell(r, idx)
        rgb = None
        try:
            fill = cell.fill
            if fill is not None and fill.patternType:
                rgb = getattr(fill.start_color, "rgb", None)
                if isinstance(rgb, str) and len(rgb) == 8:
                    rgb = rgb[2:]
        except Exception:                                      # noqa: BLE001
            rgb = None
        if rgb is None:
            unknown += 1
            continue
        if str(rgb).upper() == want:
            kept.append([ws.cell(r, c).value for c in range(1, ws.max_column + 1)])
    if not kept:
        raise RuntimeError("没有一行的「%s」是 %s 这个底色（另有 %d 行的颜色认不出来）"
                           % (column, want, unknown))
    df = pd.DataFrame(kept, columns=[str(h) if h is not None else "" for h in headers])
    out_q = _table_out(q, df, [path], root, suffix="_按色筛.xlsx")
    return out_q


# ---------------------------------------------------------------------------
# 跨家族：打包 / 哈希 / 大文件切分与合并 / 纯文本工具 / 任意两文件对比
#
# 这六支**不认格式**——它们对待文件像对待字节（哈希、切分、打包）或像对待文本
# （纯文本工具、对比）。所以：
#   ① 大小要先算清楚再动手（切分要给用户一个「会切成几份」的明确数字）；
#   ② 文本工具要**认得出编码**（国内 CSV 一半是 GBK，按 UTF-8 硬读会毁掉原文）；
#   ③ 对比要说明**按什么比**（文本按行、二进制按字节），别混着来。
# ---------------------------------------------------------------------------

def pack_zip(paths, *, name=None, out_dir=None, root: str | None = None) -> str:
    """**打包成 zip**：把选中的文件打进一个压缩包（文件夹另外用系统的压缩就好）。"""
    import zipfile

    if not paths:
        raise RuntimeError("至少要选一份文件")
    first = pathlib.Path(str(paths[0]))
    base = _default_dir(first, out_dir)
    target = pathlib.Path(str(name)) if name else base / ("%s等%d份.zip" % (first.stem, len(paths)))
    if target.suffix.lower() != ".zip":
        target = target.with_suffix(".zip")
    dst = out_path(_avoid_clobber(target, list(paths)), root)
    used = set()
    with zipfile.ZipFile(str(dst), "w", zipfile.ZIP_DEFLATED) as z:
        for p in paths:
            q = in_path(p, root)
            arc = q.name
            n = 1
            while arc in used:                     # 不同目录下同名：加序号，别互相盖掉
                n += 1
                arc = "%s_%d%s" % (q.stem, n, q.suffix)
            used.add(arc)
            z.write(str(q), arc)
    return str(dst)


def file_hash(paths, *, out=None, root: str | None = None) -> str:
    """**算哈希**（MD5 / SHA1 / SHA256）+ 体积：核验文件有没有被改过、两份是不是同一份。"""
    import hashlib

    import pandas as pd

    if not paths:
        raise RuntimeError("至少要选一份文件")
    rows = []
    for p in paths:
        q = in_path(p, root)
        md5, sha1, sha256 = hashlib.md5(), hashlib.sha1(), hashlib.sha256()
        with open(str(q), "rb") as f:
            while True:
                chunk = f.read(1024 * 1024)
                if not chunk:
                    break
                md5.update(chunk)
                sha1.update(chunk)
                sha256.update(chunk)
        rows.append({"文件": q.name, "字节": q.stat().st_size,
                     "MD5": md5.hexdigest(), "SHA1": sha1.hexdigest(), "SHA256": sha256.hexdigest()})
    target = pathlib.Path(str(out)) if out else pathlib.Path(str(paths[0])).parent / "文件哈希.xlsx"
    return _write_table(pd.DataFrame(rows), _avoid_clobber(target, list(paths)), root, sheet_name="哈希")


def file_split(path, *, size_mb=None, parts=None, out_dir=None, root: str | None = None) -> list:
    """**大文件切分**：按每份多少 MB（`size_mb`）或切成几份（`parts`）切开，后缀带序号。

    合并回来用「切片合并」那一支（它按序号拼）。"""
    q = in_path(path, root)
    total = q.stat().st_size
    if size_mb:
        limit = int(float(size_mb) * 1024 * 1024)
        if limit < 1024:
            raise RuntimeError("每份至少 1KB（现在是 %s MB）" % size_mb)
        n = max(1, (total + limit - 1) // limit)
    elif parts:
        n = int(parts)
        if n < 2:
            raise RuntimeError("切几份要 ≥2（现在是 %s）；不想切就别点这一支" % parts)
        if n > total:
            raise RuntimeError("要切 %d 份，但文件只有 %d 字节——每份分不到一个字节" % (n, total))
    else:
        raise RuntimeError("要么给 size_mb（每份多大），要么给 parts（切几份）")
    _cap_outputs(n, "这次切分")
    step = (total + n - 1) // n
    base = _default_dir(q, out_dir)
    outs = []
    with open(str(q), "rb") as f:
        for i in range(n):
            chunk = f.read(step)
            if not chunk:
                break
            target = base / ("%s.part%03d" % (q.name, i + 1))
            dst = out_path(_avoid_clobber(target, [path]), root)
            dst.write_bytes(chunk)
            outs.append(str(dst))
    if len(outs) < 2:
        for o in outs:
            pathlib.Path(o).unlink(missing_ok=True)
        raise RuntimeError("这个大小切不出两份来")
    return outs


def file_join(paths, *, out=None, root: str | None = None) -> str:
    """**切片合并**：把 `xxx.part001`、`xxx.part002`… 按序号拼回去（顺序按文件名排，不按你点的顺序）。"""
    if not paths or len(paths) < 2:
        raise RuntimeError("这一支要选两份以上切片")
    qs = [in_path(p, root) for p in paths]
    # ⚠️ 先要求**每一个**都长得像切片：不然 `big.bin` 这种「正好等于前缀」的文件会混进同一份的
    #    判定里，然后在下面那行 `.group(1)` 上崩成 AttributeError（判据抓到的）
    not_part = [q.name for q in qs if not re.search(r"\.part\d+$", q.name)]
    if not_part:
        raise RuntimeError("这些不是切片文件（名字要有 .partNNN 后缀）：%s" % "、".join(not_part))
    base_name = re.sub(r"\.part\d+$", "", qs[0].name)
    same = [q for q in qs if re.sub(r"\.part\d+$", "", q.name) == base_name]
    if len(same) != len(qs):
        raise RuntimeError("这些切片不是同一份文件的（名字前缀对不上：%s）"
                           % "、".join(sorted({re.sub(r"\.part\d+$", "", q.name) for q in qs})))
    same.sort(key=lambda q: q.name)
    seq = [int(re.search(r"\.part(\d+)$", q.name).group(1)) for q in same]
    if seq != list(range(seq[0], seq[0] + len(seq))):
        raise RuntimeError("切片序号不连续（%s）——少了中间那几片就拼不出原文件"
                           % "、".join(str(x) for x in seq))
    target = pathlib.Path(str(out)) if out else same[0].parent / base_name
    dst = out_path(_avoid_clobber(target, [str(x) for x in same]), root)
    with open(str(dst), "wb") as w:
        for q in same:
            w.write(q.read_bytes())
    return str(dst)


_TEXT_ACTIONS = ("dedupe", "sort", "count", "upper", "lower", "trim-lines", "drop-empty", "replace")


def text_tools(path, *, action="sort", find=None, replace="", desc=False, out=None,
               root: str | None = None) -> str:
    """**纯文本工具**：`sort` 排序 / `dedupe` 去重 / `count` 统计 / `upper`·`lower` 大小写 /
    `trim-lines` 去行首尾空白 / `drop-empty` 删空行 / `replace` 查找替换。

    ⚠️ 编码**自动认**（BOM → UTF-8 → GB18030 → Big5），产物**一律 UTF-8**。"""
    if action not in _TEXT_ACTIONS:
        raise RuntimeError("action 只能是 %s（现在是 %s）" % ("、".join(_TEXT_ACTIONS), action))
    q = in_path(path, root)
    raw = q.read_bytes()
    enc = None
    if raw.startswith(b"\xef\xbb\xbf"):
        enc = "utf-8-sig"
    elif raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        enc = "utf-16"
    else:
        for cand in ("utf-8", "gb18030", "big5"):
            try:
                raw.decode(cand)
                enc = cand
                break
            except UnicodeDecodeError:
                continue
    if not enc:
        raise RuntimeError("认不出这份文本的编码——先用「文本编码转换」把它转成 UTF-8")
    lines = raw.decode(enc).splitlines()
    if action == "dedupe":
        seen, kept = set(), []
        for ln in lines:
            if ln not in seen:
                seen.add(ln)
                kept.append(ln)
        if len(kept) == len(lines):
            raise RuntimeError("这份文本里没有重复行（%d 行全是唯一的）" % len(lines))
        lines = kept
    elif action == "sort":
        lines = sorted(lines, reverse=bool(desc))
    elif action == "count":
        words = re.findall(r"\S+", "\n".join(lines))
        chars = sum(1 for ch in "\n".join(lines) if not ch.isspace())
        body = "行数\t%d\n词数\t%d\n字符数（不含空白）\t%d\n" % (len(lines), len(words), chars)
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_统计.txt" % q.stem)
        dst = out_path(_avoid_clobber(target, [q]), root)
        dst.write_text(body, encoding="utf-8")
        return str(dst)
    elif action == "upper":
        lines = [ln.upper() for ln in lines]
    elif action == "lower":
        lines = [ln.lower() for ln in lines]
    elif action == "trim-lines":
        lines = [ln.strip() for ln in lines]
    elif action == "drop-empty":
        kept = [ln for ln in lines if ln.strip()]
        if len(kept) == len(lines):
            raise RuntimeError("这份文本里没有空行")
        lines = kept
    elif action == "replace":
        if not find:
            raise RuntimeError("replace 要给 find=…")
        joined = "\n".join(lines)
        new = joined.replace(str(find), str(replace))
        if new == joined:
            raise RuntimeError("没找到「%s」" % find)
        lines = new.splitlines()
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_%s%s" % (q.stem, action, q.suffix))
    dst = out_path(_avoid_clobber(target, [q]), root)
    dst.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return str(dst)


def file_compare(left, right, *, mode="auto", out=None, root: str | None = None) -> str:
    """**任意两份文件对比**：`mode="text"` 按行比 / `"binary"` 按字节比 / `"auto"` 看后缀自己挑。

    文本模式给出**逐行差异**（多出/少掉/不同）；二进制模式给「第几字节开始不同」+ 两边大小。"""
    import pandas as pd

    ql = in_path(left, root)
    qr = in_path(right, root)
    text_exts = {"txt", "csv", "tsv", "md", "json", "yaml", "yml", "xml", "html", "sql", "py", "js"}
    how = mode
    if how == "auto":
        how = "text" if (ql.suffix.lstrip(".").lower() in text_exts and
                         qr.suffix.lstrip(".").lower() in text_exts) else "binary"
    if how not in ("text", "binary"):
        raise RuntimeError("mode 只能是 text / binary / auto（现在是 %s）" % mode)
    if how == "binary":
        a, b = ql.read_bytes(), qr.read_bytes()
        if a == b:
            raise RuntimeError("两份文件的字节完全一样（没有差异）")
        diff_at = next((i for i in range(min(len(a), len(b))) if a[i] != b[i]), min(len(a), len(b)))
        rows = [{"项目": "左", "值": "%s（%d 字节）" % (ql.name, len(a))},
                {"项目": "右", "值": "%s（%d 字节）" % (qr.name, len(b))},
                {"项目": "第一个不同的字节", "值": "第 %d 字节" % (diff_at + 1)},
                {"项目": "两边长度", "值": "差 %d 字节" % (len(b) - len(a))}]
        target = ql.parent / ("%s_对比.xlsx" % ql.stem)
        return _write_table(pd.DataFrame(rows), _avoid_clobber(target, [left, right]), root, sheet_name="差异")
    lt = _read_text_lines(ql, root)
    rt = _read_text_lines(qr, root)
    rows = []
    for i in range(max(len(lt), len(rt))):
        a = lt[i] if i < len(lt) else None
        b = rt[i] if i < len(rt) else None
        if a == b:
            continue
        if a is None:
            rows.append({"行": i + 1, "差异": "右边多这一行", "左": "", "右": b[:200]})
        elif b is None:
            rows.append({"行": i + 1, "差异": "左边多这一行", "左": a[:200], "右": ""})
        else:
            rows.append({"行": i + 1, "差异": "这一行不同", "左": a[:200], "右": b[:200]})
    if not rows:
        raise RuntimeError("两份文本逐行一样（没有差异）")
    target = ql.parent / ("%s_对比.xlsx" % ql.stem)
    return _write_table(pd.DataFrame(rows), _avoid_clobber(target, [left, right]), root, sheet_name="差异")


def _read_text_lines(q, root=None) -> list:
    raw = q.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030", "big5", "utf-16"):
        try:
            return raw.decode(enc).splitlines()
        except UnicodeDecodeError:
            continue
    raise RuntimeError("读不出这份文本（编码认不出来）：%s" % q.name)


# ---------------------------------------------------------------------------
# 文件元数据（一份入口管五种格式）
#
# 前面已经有了零散的三支：`pdf-set-info`（PDF 文档信息）、`docx-set-props`（Word 属性）、
# `image-exif`（照片 EXIF）。但它们各管一摊，用户拿到的是一堆「看格式选工具」。
# 这一支把它们收成**一个入口**：按下后缀分派，读 / 写 / 清空三档。
#
# 三条口径：
#   ① **字段名归一**：Word 叫 author、Excel 叫 creator、PDF 叫 Author——界面上统一成
#      「标题/作者/主题/关键词/备注/类别」，各格式自己翻译；
#   ② **PNG 写不了 EXIF** 就明说（PNG 的元数据是 tEXt/iTXt 那一套，与 EXIF 不是一回事），
#      别假装写进去了；
#   ③ 只改点名的那几项，**没给的不动**（清空是另一档 `clear`）。
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# 文件元数据（一份入口管六种格式）——**第二批：把能改的全铺开**
#
# 设计口径（与前面几支一脉相承）：
#   ① **字段名归一**：Word 叫 author、Excel 叫 creator、PDF 叫 Author、EXIF 叫 Artist——
#      界面上统一成中文名（标题/作者/公司/版权…），各格式自己翻译。
#      用户**只写中文名**，屏幕上不会出现 `creator` 这类实现词。
#   ② **没给的不动**：只改点名的那几项；清空是另一档 `clear`。
#   ③ 认不出的字段名**明确报错并列出这个格式支持哪些**——不静默忽略（静默忽略比报错更难查）。
#   ④ 有些字段**改了会被程序覆盖**（Office 的页数/字数、EXIF 的宽高），这些**只读**，
#      列在 `read` 里但 write 会明确拒绝。
#
# 覆盖到哪：见模块末尾 `_META_FIELDS_BY_FORMAT`（read 时会一并回报，界面上可以照着填）。
# ---------------------------------------------------------------------------

# 用户写的字段名（中文 / 英文 / 技术键）→ 规范键
_META_ALIAS = {
    # ── Office 核心属性（docProps/core.xml） ──
    "标题": "title", "title": "title",
    "主题": "subject", "subject": "subject",
    "作者": "author", "author": "author", "creator": "author",
    "关键词": "keywords", "keywords": "keywords",
    "备注": "comment", "comment": "comment", "comments": "comment", "description": "comment",
    "类别": "category", "category": "category",
    "最后修改者": "last_modified_by", "last_modified_by": "last_modified_by", "lastModifiedBy": "last_modified_by",
    "修订号": "revision", "revision": "revision",
    "创建时间": "created", "created": "created",
    "修改时间": "modified", "modified": "modified",
    "上次打印": "last_printed", "last_printed": "last_printed", "lastPrinted": "last_printed",
    "内容状态": "content_status", "content_status": "content_status", "contentStatus": "content_status",
    "标识符": "identifier", "identifier": "identifier",
    "语言": "language", "language": "language",
    "版本": "version", "version": "version",
    # ── Office 应用属性（docProps/app.xml） ──
    "公司": "company", "company": "company", "Company": "company",
    "经理": "manager", "manager": "manager", "Manager": "manager",
    "模板": "template", "template": "template", "Template": "template",
    "超链接基址": "hyperlink_base", "hyperlink_base": "hyperlink_base", "HyperlinkBase": "hyperlink_base",
    # ── PDF ──
    "生成程序": "creator_tool", "creator_tool": "creator_tool", "Creator": "creator_tool",
    "生产工具": "producer", "producer": "producer", "Producer": "producer",
    "版权": "rights", "copyright": "rights", "rights": "rights", "Copyright": "rights",
    "出版者": "publisher", "publisher": "publisher",
    "贡献者": "contributor", "contributor": "contributor",
    "评分": "rating", "rating": "rating", "Rating": "rating",
    "标记": "label", "label": "label", "Label": "label",
    # ── 图片（EXIF / PNG） ──
    "厂商": "make", "make": "make", "Make": "make",
    "机型": "model", "model": "model", "Model": "model",
    "软件": "software", "software": "software", "Software": "software",
    "日期": "datetime", "datetime": "datetime", "DateTime": "datetime",
    "拍摄时间": "datetime_original", "datetime_original": "datetime_original",
    "XP标题": "xp_title", "xp_title": "xp_title",
    "XP作者": "xp_author", "xp_author": "xp_author",
    "XP备注": "xp_comment", "xp_comment": "xp_comment",
    "XP关键词": "xp_keywords", "xp_keywords": "xp_keywords",
    "XP主题": "xp_subject", "xp_subject": "xp_subject",
    "纬度": "gps_lat", "gps_lat": "gps_lat", "GPSLatitude": "gps_lat",
    "经度": "gps_lon", "gps_lon": "gps_lon", "GPSLongitude": "gps_lon",
    "海拔": "gps_alt", "gps_alt": "gps_alt", "GPSAltitude": "gps_alt",
    "方向": "orientation", "orientation": "orientation", "Orientation": "orientation",
    "横向DPI": "x_dpi", "x_dpi": "x_dpi", "XResolution": "x_dpi",
    "纵向DPI": "y_dpi", "y_dpi": "y_dpi", "YResolution": "y_dpi",
    "免责声明": "disclaimer", "disclaimer": "disclaimer", "Disclaimer": "disclaimer",
    "来源": "source", "source": "source", "Source": "source",
    "警告": "warning", "warning": "warning", "Warning": "warning",
    "作者栏": "author", "byline": "author", "By-line": "author",
    # ── MP3 ──
    "专辑": "album", "album": "album", "Album": "album",
    "流派": "genre", "genre": "genre", "Genre": "genre",
}

# 每个格式「能改哪些」（read 时回报给界面/用户，write 时当作白名单）
_META_FIELDS_BY_FORMAT = {
    "Word": ["标题", "主题", "作者", "关键词", "备注", "类别", "最后修改者", "修订号", "创建时间",
             "修改时间", "上次打印", "内容状态", "标识符", "语言", "版本", "公司", "经理", "模板", "超链接基址"],
    "Excel": ["标题", "主题", "作者", "关键词", "备注", "类别", "最后修改者", "修订号", "创建时间",
              "修改时间", "上次打印", "内容状态", "标识符", "语言", "版本"],
    "PowerPoint": ["标题", "主题", "作者", "关键词", "备注", "类别", "最后修改者", "修订号", "创建时间",
                   "修改时间", "上次打印", "内容状态", "标识符", "语言", "版本",
                   "公司", "经理", "模板", "超链接基址"],
    "PDF": ["标题", "主题", "作者", "关键词", "生成程序", "生产工具", "创建时间", "修改时间",
            "版权", "出版者", "贡献者", "语言", "评分", "标记"],
    "图片": ["标题", "作者", "备注", "版权", "软件", "厂商", "机型", "日期", "拍摄时间",
             "XP标题", "XP作者", "XP备注", "XP关键词", "XP主题", "纬度", "经度", "海拔", "方向",
             "横向DPI", "纵向DPI"],
    "PNG": ["标题", "作者", "备注", "版权", "软件", "免责声明", "来源", "警告", "创建时间"],
    "ODF": ["标题", "主题", "作者", "备注", "关键词", "创建时间", "修改时间", "软件", "最后修改者", "语言"],
    "EPUB": ["标题", "作者", "主题", "备注", "出版者", "语言", "标识符", "版权", "贡献者", "创建时间"],
    "RTF": ["标题", "作者", "主题", "公司", "备注", "关键词"],
    "MP3": ["标题", "作者", "专辑", "创建时间", "流派", "备注", "软件", "出版者"],
    "ZIP": ["备注"],
}

# 只读（改了会被程序覆盖）——write 时明确拒绝，别让用户以为改成了
_META_READONLY = {"页数", "字数", "字符数", "行数", "段落数", "幻灯片数", "总编辑时间", "应用程序", "程序版本"}

_OFFICE_CORE = ["title", "subject", "author", "keywords", "comment", "category", "last_modified_by",
                "revision", "created", "modified", "last_printed", "content_status", "identifier",
                "language", "version"]
_OFFICE_ATTR = {"title": "title", "subject": "subject", "author": "author", "keywords": "keywords",
                "comment": "comments", "category": "category", "last_modified_by": "last_modified_by",
                "revision": "revision", "created": "created", "modified": "modified",
                "last_printed": "last_printed", "content_status": "content_status",
                "identifier": "identifier", "language": "language", "version": "version"}
_OFFICE_ATTR_XLSX = dict(_OFFICE_ATTR, author="creator", comment="description",
                         content_status="contentStatus", last_modified_by="lastModifiedBy",
                         last_printed="lastPrinted")


def _meta_parse(data) -> dict:
    """把「字段=值」的多行文本解析成规范键 → 值。**认不出的名字在这里就报错**。"""
    out = {}
    if data is None:
        return out
    for raw in str(data).splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line and "：" not in line:
            raise RuntimeError("这一行没有等号：%s（要写成「字段=值」）" % line)
        k, v = re.split(r"[=：]", line, maxsplit=1)
        name = k.strip()
        if name in _META_READONLY:
            raise RuntimeError("「%s」是程序算出来的，改了会被覆盖——这一支不给改（只读字段）" % name)
        key = _META_ALIAS.get(name)
        if key is None:
            raise RuntimeError("认不出的字段名「%s」。这个格式能改的是：%s"
                               % (name, "、".join(_META_FIELDS_BY_FORMAT.get("Word", []))))
        out[key] = v.strip()
    return out


def _meta_check_allowed(want: dict, fmt: str) -> None:
    """白名单：这个格式不支持的字段就别假装改（比如 Excel 没有 app.xml 那套）。"""
    allowed = {_META_ALIAS[n] for n in _META_FIELDS_BY_FORMAT.get(fmt, [])}
    bad = sorted(k for k in want if k not in allowed)
    if bad:
        names = [n for n, k in _META_ALIAS.items() if k in bad and not n.isascii()]
        raise RuntimeError("%s 改不了这些字段：%s（它能改的是：%s）"
                           % (fmt, "、".join(sorted(set(names)) or bad), "、".join(_META_FIELDS_BY_FORMAT[fmt])))


def file_metadata(path, *, action="read", data=None, fields=None, title=None, author=None, subject=None,
                  keywords=None, comment=None, category=None, out=None, root: str | None = None):
    """**文件元数据**：读 / 写 / 清空。支持 OOXML（docx/pptx/xlsx）、**pdf**、
    图片（jpg·tiff·webp / png / gif / svg）、**odt·ods·odp / epub / rtf / zip / mp3**。

    `data` 一行一条「字段=值」（可写多次、认中文名）；也接受标题/作者/… 这些具名参数（常用那几个）。
    `action="write"` 只改点名的那几项（**没给的不动**）；`"clear"` 全清。"""
    if action not in ("read", "write", "clear"):
        raise RuntimeError("action 只能是 read / write / clear（现在是 %s）" % action)
    q = in_path(path, root)
    ext = q.suffix.lower().lstrip(".")
    want = _meta_parse(data if data is not None else fields)
    for k, v in (("title", title), ("author", author), ("subject", subject), ("keywords", keywords),
                 ("comment", comment), ("category", category)):
        if v is not None and str(v) != "":
            want[k] = str(v)
    if action == "write" and not want:
        raise RuntimeError("write 至少要给一项（写法：一行一条「字段=值」，例如 `标题=季度报告`）")

    if ext in ("docx", "docm", "pptx", "potx", "xlsx", "xlsm"):
        return _meta_office(q, ext, action, want, out, root)
    if ext == "pdf":
        return _meta_pdf(q, action, want, out, root)
    if ext in ("jpg", "jpeg", "tif", "tiff", "webp"):
        return _meta_image(q, action, want, out, root)
    if ext == "png":
        return _meta_png(q, action, want, out, root)
    if ext == "gif":
        return _meta_gif(q, action, want, out, root)
    if ext == "svg":
        return _meta_svg(q, action, want, out, root)
    if ext in ("odt", "ods", "odp", "odg"):
        return odf_metadata(q, action=action, data=data, out=out, root=root)
    if ext == "epub":
        return epub_metadata(q, action=action, data=data, out=out, root=root)
    if ext == "rtf":
        return rtf_metadata(q, action=action, data=data, out=out, root=root)
    if ext == "zip":
        return zip_comment(q, action=action, comment=want.get("comment"), out=out, root=root)
    if ext == "mp3":
        return mp3_metadata(q, action=action, data=data, out=out, root=root)
    raise RuntimeError("这一支支持的格式：docx / pptx / xlsx / pdf / jpg·tiff·webp / png / gif / svg（现在是 .%s）" % ext)


def wb_save_as(obj, target, q, root):
    """统一的「另存为」：`docx.Document` / `pptx.Presentation` / `openpyxl` 都是 `.save(path)`。"""
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    obj.save(str(dst))
    return str(dst)


def _meta_office(q, ext, action, want, out, root):
    fmt = "Excel" if ext in ("xlsx", "xlsm") else ("PowerPoint" if ext in ("pptx", "potx") else "Word")
    _meta_check_allowed(want, fmt)
    if ext in ("xlsx", "xlsm"):
        import openpyxl

        wb = openpyxl.load_workbook(str(q))
        props = wb.properties
        attrs = _OFFICE_ATTR_XLSX
        obj = wb
    elif ext in ("docx", "docm"):
        import docx

        obj = docx.Document(str(q))
        props = obj.core_properties
        attrs = _OFFICE_ATTR
    else:
        from pptx import Presentation

        obj = Presentation(str(q))
        props = obj.core_properties
        attrs = _OFFICE_ATTR

    if action == "read":
        cur = {n: (str(getattr(props, attrs[_META_ALIAS[n]], "") or "") if _META_ALIAS[n] in attrs else "")
               for n in _META_FIELDS_BY_FORMAT[fmt]}
        app = _read_app_props(q)
        for n in ("公司", "经理", "模板", "超链接基址"):
            if n in cur:
                cur[n] = app.get(_META_ALIAS[n], "")
        return {"file": q.name, "format": fmt, "metadata": {k: v for k, v in cur.items() if v},
                "可改字段": _META_FIELDS_BY_FORMAT[fmt]}

    # 这几个**清不成空**：库要求正整数 / datetime，塞空串会抛
    # `revision property requires positive int, got ''`（判据抓到的）。清空时留着不动。
    _UNCLEARABLE = {"revision", "created", "modified", "last_printed"}
    for key, attr in attrs.items():
        if action == "clear":
            if key in _UNCLEARABLE:
                continue
            # ⚠️ 清空写**空串**：写 None 会被库写成字面量 "None" / 回落成库自己的默认名
            setattr(props, attr, "")
        elif key in want:
            setattr(props, attr, _meta_typed(fmt, key, want[key]))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_元数据%s" % (q.stem, q.suffix))
    out_q = wb_save_as(obj, target, q, root)
    # app.xml 那四个字段走 zip 层直接改（库不暴露）
    app_want = {k: want[k] for k in ("company", "manager", "template", "hyperlink_base") if k in want}
    if app_want:
        _patch_app_props(out_q, app_want)
    return out_q


_META_NS_APP = "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"
_APP_TAGS = {"company": "Company", "manager": "Manager", "template": "Template",
             "hyperlink_base": "HyperlinkBase"}



def _meta_typed(fmt: str, key: str, value):
    """**按库的要求转类型**：python-docx 的 `revision` 只收正整数、时间字段只收 `datetime`——
    照字符串塞进去会抛 `requires positive int, got '7'` 这种（判据抓到的）。"""
    import datetime as _dt

    if key == "revision":
        try:
            n = int(str(value).strip())
        except ValueError:
            raise RuntimeError("修订号要是一个正整数（现在是 %s）" % value)
        return n if fmt != "Excel" else str(n)
    if key in ("created", "modified", "last_printed"):
        text = str(value).strip()
        for pattern in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%Y/%m/%d"):
            try:
                return _dt.datetime.strptime(text, pattern)
            except ValueError:
                continue
        raise RuntimeError("时间要写成 2026-10-03 或 2026-10-03 15:04:05（现在是 %s）" % value)
    return str(value)


def _read_app_props(q) -> dict:
    import xml.etree.ElementTree as ET
    import zipfile

    try:
        with zipfile.ZipFile(str(q)) as z:
            if "docProps/app.xml" not in z.namelist():
                return {}
            root = ET.fromstring(z.read("docProps/app.xml"))
    except Exception:                                          # noqa: BLE001
        return {}
    out = {}
    for key, tag in _APP_TAGS.items():
        el = root.find("{%s}%s" % (_META_NS_APP, tag))
        if el is not None and (el.text or "").strip():
            out[key] = el.text.strip()
    return out


def _patch_app_props(target, app_want: dict) -> None:
    """改 `docProps/app.xml` 里的公司/经理/模板/超链接基址（库不暴露这四个，只能自己动 XML）。"""
    import xml.etree.ElementTree as ET
    import zipfile

    ET.register_namespace("", _META_NS_APP)
    with zipfile.ZipFile(str(target)) as z:
        items = {n: z.read(n) for n in z.namelist()}
    if "docProps/app.xml" not in items:
        raise RuntimeError("这份文档里没有 docProps/app.xml（公司/经理这类字段存那儿）")
    root = ET.fromstring(items["docProps/app.xml"])
    for key, val in app_want.items():
        tag = "{%s}%s" % (_META_NS_APP, _APP_TAGS[key])
        el = root.find(tag)
        if el is None:
            el = ET.SubElement(root, tag)
        el.text = "" if val is None else str(val)
    items["docProps/app.xml"] = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    with zipfile.ZipFile(str(target), "w", zipfile.ZIP_DEFLATED) as z:
        for n, b in items.items():
            z.writestr(n, b)


def _meta_pdf(q, action, want, out, root):
    _meta_check_allowed(want, "PDF")
    pdf = pj.open(str(q))
    try:
        info_keys = {"title": "Title", "author": "Author", "subject": "Subject", "keywords": "Keywords",
                     "creator_tool": "Creator", "producer": "Producer", "created": "CreationDate",
                     "modified": "ModDate"}
        if action == "read":
            cur = {}
            for key, name in info_keys.items():
                v = pdf.docinfo.get(_nm(name))
                if v:
                    cur[key] = str(v)
            with pdf.open_metadata() as meta:
                for key, name in (("rights", "dc:rights"), ("publisher", "dc:publisher"),
                                  ("contributor", "dc:contributor"), ("language", "dc:language"),
                                  ("rating", "xmp:Rating"), ("label", "xmp:Label")):
                    try:
                        v = meta.get(name)
                    except Exception:                          # noqa: BLE001
                        v = None
                    if v:
                        cur[key] = str(v)
            names = {_META_ALIAS[n]: n for n in _META_FIELDS_BY_FORMAT["PDF"]}
            return {"file": q.name, "format": "PDF",
                    "metadata": {names.get(k, k): v for k, v in cur.items()},
                    "可改字段": _META_FIELDS_BY_FORMAT["PDF"]}
        if action == "clear":
            for key in list(pdf.docinfo.keys()):
                del pdf.docinfo[key]
            if pj.Name.Metadata in pdf.Root:
                del pdf.Root[pj.Name.Metadata]
        else:
            for key, name in info_keys.items():
                if key in want:
                    pdf.docinfo[_nm(name)] = str(want[key])
            xmp = {k: v for k, v in want.items()
                   if k in ("rights", "publisher", "contributor", "language", "rating", "label")}
            if xmp:
                with pdf.open_metadata() as meta:
                    pairs = {"rights": "dc:rights", "publisher": "dc:publisher",
                             "contributor": "dc:contributor", "language": "dc:language",
                             "rating": "xmp:Rating", "label": "xmp:Label"}
                    for k, v in xmp.items():
                        meta[pairs[k]] = str(v)
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_元数据.pdf" % q.stem)
        return save_pdf(pdf, _avoid_clobber(target, [str(q)]), root)
    finally:
        pdf.close()


_EXIF_TEXT = {"title": 0x010E, "author": 0x013B, "copyright": 0x8298, "software": 0x0131,
              "make": 0x010F, "model": 0x0110, "datetime": 0x0132, "datetime_original": 0x9003}
_XP_TAGS = {"xp_title": 0x9C9B, "xp_comment": 0x9C9C, "xp_author": 0x9C9D,
            "xp_keywords": 0x9C9E, "xp_subject": 0x9C9F}


def _meta_image(q, action, want, out, root):
    from PIL import Image

    _meta_check_allowed(want, "图片")
    with Image.open(str(q)) as im:
        ex = im.getexif()
        if action == "read":
            cur = {}
            for key, tag in _EXIF_TEXT.items():
                v = ex.get(tag)
                if v:
                    cur[key] = str(v)
            for key, tag in _XP_TAGS.items():
                v = ex.get(tag)
                if v:
                    cur[key] = _xp_decode(v)
            raw = ex.get(0x9286) or b""
            if isinstance(raw, bytes) and raw:
                cur["comment"] = (raw[8:].decode("utf-16-be", "replace")
                                  if raw.startswith(b"UNICODE\x00") else raw.decode("ascii", "replace"))
            gps = {}
            try:
                gps = ex.get_ifd(0x8825) or {}
            except Exception:                                  # noqa: BLE001
                gps = {}
            for key, tag, ref in (("gps_lat", 2, 1), ("gps_lon", 4, 3)):
                if tag in gps:
                    cur[key] = "%s %s" % (_gps_to_deg(gps[tag]), gps.get(ref, ""))
            if 6 in gps:
                cur["gps_alt"] = str(gps[6])
            for key, tag in (("orientation", 0x0112), ("x_dpi", 0x011A), ("y_dpi", 0x011B)):
                v = ex.get(tag)
                if v:
                    cur[key] = str(v)
            names = {_META_ALIAS[n]: n for n in _META_FIELDS_BY_FORMAT["图片"]}
            return {"file": q.name, "format": "图片（EXIF）",
                    "metadata": {names.get(k, k): v for k, v in cur.items()},
                    "可改字段": _META_FIELDS_BY_FORMAT["图片"]}
        if action == "clear":
            for tag in list(_EXIF_TEXT.values()) + list(_XP_TAGS.values()) + [0x9286, 0x0112]:
                if tag in ex:
                    del ex[tag]
        else:
            notes = []
            for key, tag in _EXIF_TEXT.items():
                if key not in want:
                    continue
                text = str(want[key])
                if text.isascii():
                    ex[tag] = text
                else:
                    # ⚠️ ImageDescription / Artist 是老标签、**只认 ASCII**，中文写进去会变 `????`
                    notes.append("%s：%s" % ({"title": "标题", "author": "作者", "copyright": "版权"}.get(key, key), text))
            for key, tag in _XP_TAGS.items():
                if key in want:
                    # XP* 是 UTF-16，**能直接装中文**——比老标签友好
                    ex[tag] = str(want[key]).encode("utf-16-le") + b"\x00\x00"
            if "comment" in want:
                notes.append(str(want["comment"]))
            if notes:
                ex[0x9286] = b"UNICODE\x00" + "\n".join(notes).encode("utf-16-be")
            if "orientation" in want:
                ex[0x0112] = int(float(want["orientation"]))
            for key, tag in (("x_dpi", 0x011A), ("y_dpi", 0x011B)):
                if key in want:
                    ex[tag] = float(want[key])
            gps_want = {k: want[k] for k in ("gps_lat", "gps_lon", "gps_alt") if k in want}
            if gps_want:
                _write_gps(ex, gps_want)
        fmt = (im.format or "JPEG").upper()
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_元数据%s" % (q.stem, q.suffix))
        dst = out_path(_avoid_clobber(target, [str(q)]), root)
        data = ex.tobytes()
        keep = im.convert("RGB") if fmt in ("JPEG", "JPG") and im.mode not in ("RGB", "L") else im
        if fmt in ("JPEG", "JPG"):
            keep.save(str(dst), format="JPEG", exif=data, quality=95)
        else:
            keep.save(str(dst), format=fmt, exif=data)
        return str(dst)


def _xp_decode(v):
    if isinstance(v, bytes):
        return v.decode("utf-16-le", "replace").rstrip("\x00")
    return str(v)


def _gps_to_deg(coord):
    """EXIF 的 GPS 坐标是「度/分/秒」三个有理数。"""
    try:
        d, m, s = [float(x) for x in coord]
        return round(d + m / 60 + s / 3600, 6)
    except Exception:                                          # noqa: BLE001
        return str(coord)


def _deg_to_gps(deg: float):
    from PIL.TiffImagePlugin import IFDRational

    deg = abs(float(deg))
    d = int(deg)
    m = int((deg - d) * 60)
    s = round(((deg - d) * 60 - m) * 60 * 10000)
    return (IFDRational(d, 1), IFDRational(m, 1), IFDRational(s, 10000))


def _write_gps(ex, gps_want):
    """写 GPS：**度分秒**要转成有理数，南北/东西方向另存一个 Ref 标签。"""
    ifd = ex.get_ifd(0x8825)
    if "gps_lat" in gps_want:
        val = gps_want["gps_lat"].strip()
        sign = -1 if val.startswith("-") else 1
        ifd[1] = "S" if sign < 0 else "N"
        ifd[2] = _deg_to_gps(val)
    if "gps_lon" in gps_want:
        val = gps_want["gps_lon"].strip()
        sign = -1 if val.startswith("-") else 1
        ifd[3] = "W" if sign < 0 else "E"
        ifd[4] = _deg_to_gps(val)
    if "gps_alt" in gps_want:
        alt = float(gps_want["gps_alt"])
        ifd[5] = 1 if alt < 0 else 0
        ifd[6] = abs(alt)


_PNG_KEYS = {"title": "Title", "author": "Author", "comment": "Description", "copyright": "Copyright",
             "software": "Software", "disclaimer": "Disclaimer", "source": "Source",
             "warning": "Warning", "created": "Creation Time"}


def _meta_png(q, action, want, out, root):
    """PNG 的元数据是 **tEXt/iTXt 那套**（与 EXIF 不是一回事）。`PngInfo` 能直接写。"""
    from PIL import Image
    from PIL.PngImagePlugin import PngInfo

    _meta_check_allowed(want, "PNG")
    with Image.open(str(q)) as im:
        if action == "read":
            cur = {}
            for k, v in (im.info or {}).items():
                if isinstance(v, str) and v.strip():
                    cur[k] = v.strip()
            names = {v: _META_ALIAS[k] for k, v in _PNG_KEYS.items()}
            return {"file": q.name, "format": "PNG（tEXt）",
                    "metadata": {names.get(k, k): v for k, v in cur.items()},
                    "可改字段": _META_FIELDS_BY_FORMAT["PNG"]}
        info = PngInfo()
        if action == "write":
            for key, tag in _PNG_KEYS.items():
                if key in want:
                    info.add_text(tag, str(want[key]), zip=False)
            if "x_dpi" in want or "y_dpi" in want:
                x = float(want.get("x_dpi", want.get("y_dpi", 72)))
                y = float(want.get("y_dpi", want.get("x_dpi", 72)))
                im.info["dpi"] = (x, y)
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_元数据.png" % q.stem)
        dst = out_path(_avoid_clobber(target, [str(q)]), root)
        keep = im.convert("RGBA") if "A" in im.mode else im.convert("RGB")
        # ⚠️ `PngInfo` 没有 `.text`（不能靠它数写了几条）——自己数。一个 tEXt 都没有
        #    （比如只改了 DPI、或者 action=clear）就直接存，别再塞一个空的 pnginfo
        wrote = sum(1 for k in _PNG_KEYS if k in want) if action == "write" else 0
        if wrote:
            keep.save(str(dst), pnginfo=info)
        else:
            keep.save(str(dst))
        return str(dst)


def _meta_gif(q, action, want, out, root):
    """GIF 的元数据只有**注释块**（外加循环次数/帧延时这类，那属于画面不属于元数据）。"""
    from PIL import Image

    allowed = {"comment", "software", "title"}
    bad = sorted(k for k in want if k not in allowed)
    if bad:
        raise RuntimeError("GIF 只有注释这一处元数据（能改：备注/软件/标题），改不了：%s" % "、".join(bad))
    with Image.open(str(q)) as im:
        if action == "read":
            cur = {}
            if isinstance(im.info.get("comment"), bytes):
                cur["comment"] = im.info["comment"].decode("utf-8", "replace")
            return {"file": q.name, "format": "GIF（注释块）", "metadata": cur,
                    "可改字段": ["备注"]}
        text = want.get("comment") or want.get("software") or want.get("title") or ""
        target = pathlib.Path(str(out)) if out else q.parent / ("%s_元数据.gif" % q.stem)
        dst = out_path(_avoid_clobber(target, [str(q)]), root)
        frames = []
        for i in range(getattr(im, "n_frames", 1)):
            im.seek(i)
            frames.append(im.convert("RGBA"))
        frames[0].save(str(dst), save_all=True, append_images=frames[1:],
                       duration=im.info.get("duration", 100), loop=im.info.get("loop", 0),
                       comment=str(text).encode("utf-8"))
        return str(dst)


def _meta_svg(q, action, want, out, root):
    """SVG 的元数据是 `<title>` / `<desc>`（RDF/XMP 那套也能塞，这里先做这两个最常用的）。"""
    import xml.etree.ElementTree as ET

    bad = sorted(k for k in want if k not in ("title", "comment"))
    if bad:
        raise RuntimeError("SVG 这一支只改 `<title>` 与 `<desc>`（对应「标题」「备注」），改不了：%s" % "、".join(bad))
    raw = q.read_text(encoding="utf-8", errors="replace")
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    root_el = ET.fromstring(raw)
    ns = "{http://www.w3.org/2000/svg}"
    if action == "read":
        cur = {}
        for key, tag in (("title", "title"), ("comment", "desc")):
            el = root_el.find(ns + tag)
            if el is not None and (el.text or "").strip():
                cur[key] = el.text.strip()
        return {"file": q.name, "format": "SVG", "metadata": cur, "可改字段": ["标题", "备注"]}
    for key, tag in (("title", "title"), ("comment", "desc")):
        if key not in want and action != "clear":
            continue
        el = root_el.find(ns + tag)
        if el is None:
            el = ET.Element(ns + tag)
            root_el.insert(0, el)
        el.text = "" if action == "clear" else str(want.get(key, ""))
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_元数据.svg" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    dst.write_text(ET.tostring(root_el, encoding="unicode"), encoding="utf-8")
    return str(dst)

# ---------------------------------------------------------------------------
# 文件元数据（第三批）：ODF / EPUB / RTF / ZIP 注释 / MP3(ID3)
#
# 这五种**都不用新依赖**——ODF 与 EPUB 本身就是 zip + XML、RTF 是纯文本、
# ZIP 注释是 zipfile 自带的、ID3v2 的文本帧标准很短可以手写。
#
# 两条口径：
#   ① **改 zip 里的 XML 要原样回写其它条目**（`writestr` 会重新压缩，但**不能丢条目**）；
#   ② RTF 与 ID3 都是**字节级**的格式，中文要按各自规矩编（RTF 用 `\'xx` 转义、
#      ID3 文本帧第一字节声明编码）——塞 UTF-8 进去在别的软件里就是乱码。
# ---------------------------------------------------------------------------

_ODF_NS = {
    "office": "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
    "dc": "http://purl.org/dc/elements/1.1/",
    "meta": "urn:oasis:names:tc:opendocument:xmlns:meta:1.0",
}
_ODF_MAP = {
    "title": ("dc", "title"), "author": ("dc", "creator"), "subject": ("dc", "subject"),
    "comment": ("dc", "description"), "keywords": ("meta", "keyword"),
    "created": ("meta", "creation-date"), "modified": ("dc", "date"),
    "software": ("meta", "generator"), "last_modified_by": ("meta", "initial-creator"),
    "language": ("dc", "language"),
}


def _zip_patch(q, part, patcher, out, root, suffix=None):
    """改 zip 里**一个条目**再原样写回（其它条目一个不动）。"""
    import zipfile

    with zipfile.ZipFile(str(q)) as z:
        items = {n: z.read(n) for n in z.namelist()}
    if part not in items:
        raise RuntimeError("这个文件里没有 %s（它不是那种格式，或者结构不标准）" % part)
    items[part] = patcher(items[part])
    target = pathlib.Path(str(out)) if out else q.parent / ("%s%s" % (q.stem, suffix or q.suffix))
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    with zipfile.ZipFile(str(dst), "w", zipfile.ZIP_DEFLATED) as z:
        for n, b in items.items():
            z.writestr(n, b)
    return str(dst)


def odf_metadata(path, *, action="read", data=None, out=None, root: str | None = None):
    """**ODF（odt / ods / odp）的元数据**：`meta.xml` 里那套（与 OOXML 几乎一样）。

    能改：标题 / 主题 / 作者 / 备注 / 关键词 / 创建时间 / 修改时间 / 软件 / 最后修改者 / 语言。"""
    import xml.etree.ElementTree as ET

    q = in_path(path, root)
    if q.suffix.lower().lstrip(".") not in ("odt", "ods", "odp", "odg", "odf"):
        raise RuntimeError("这一支只吃 ODF 家族（odt / ods / odp）")
    want = _meta_parse(data)

    def read_it(blob):
        root_el = ET.fromstring(blob)
        meta = root_el.find("{%s}meta" % _ODF_NS["office"])
        cur = {}
        if meta is None:
            return cur
        for key, (ns, tag) in _ODF_MAP.items():
            el = meta.find("{%s}%s" % (_ODF_NS[ns], tag))
            if el is not None and (el.text or "").strip():
                cur[key] = el.text.strip()
        return cur

    if action == "read":
        import zipfile

        with zipfile.ZipFile(str(q)) as z:
            blob = z.read("meta.xml")
        names = {_META_ALIAS[n]: n for n in _META_FIELDS_BY_FORMAT.get("ODF", [])}
        return {"file": q.name, "format": "ODF",
                "metadata": {names.get(k, k): v for k, v in read_it(blob).items()},
                "可改字段": _META_FIELDS_BY_FORMAT.get("ODF", [])}
    allowed = {_META_ALIAS[n] for n in _META_FIELDS_BY_FORMAT.get("ODF", [])}
    bad = sorted(k for k in want if k not in allowed)
    if bad:
        raise RuntimeError("ODF 改不了这些字段：%s（能改：%s）"
                           % ("、".join(bad), "、".join(_META_FIELDS_BY_FORMAT.get("ODF", []))))

    def patch_it(blob):
        ET.register_namespace("office", _ODF_NS["office"])
        ET.register_namespace("dc", _ODF_NS["dc"])
        ET.register_namespace("meta", _ODF_NS["meta"])
        root_el = ET.fromstring(blob)
        meta = root_el.find("{%s}meta" % _ODF_NS["office"])
        if meta is None:
            meta = ET.SubElement(root_el, "{%s}meta" % _ODF_NS["office"])
        for key, (ns, tag) in _ODF_MAP.items():
            if key not in want and action != "clear":
                continue
            full = "{%s}%s" % (_ODF_NS[ns], tag)
            el = meta.find(full)
            if el is None:
                el = ET.SubElement(meta, full)
            el.text = "" if action == "clear" else str(want.get(key, ""))
        return ET.tostring(root_el, encoding="utf-8", xml_declaration=True)

    return _zip_patch(q, "meta.xml", patch_it, out, root)


_EPUB_DC = {"title": "title", "author": "creator", "subject": "subject", "comment": "description",
            "publisher": "publisher", "language": "language", "identifier": "identifier",
            "rights": "rights", "contributor": "contributor", "created": "date"}


def epub_metadata(path, *, action="read", data=None, out=None, root: str | None = None):
    """**EPUB 的元数据**（`.opf` 里的 Dublin Core）：标题 / 作者 / 主题 / 备注 / 出版者 /
    语言 / 标识符 / 版权 / 贡献者 / 日期。"""
    import xml.etree.ElementTree as ET
    import zipfile

    q = in_path(path, root)
    if q.suffix.lower().lstrip(".") != "epub":
        raise RuntimeError("这一支只吃 .epub")
    with zipfile.ZipFile(str(q)) as z:
        opf = next((n for n in z.namelist() if n.lower().endswith(".opf")), None)
        if opf is None:
            raise RuntimeError("这个 epub 里没有 .opf 元数据文件（结构不标准）")
        blob = z.read(opf)
    ns = {"opf": "http://www.idpf.org/2007/opf", "dc": "http://purl.org/dc/elements/1.1/"}
    want = _meta_parse(data)

    def read_it(b):
        root_el = ET.fromstring(b)
        meta = root_el.find("opf:metadata", ns)
        cur = {}
        if meta is None:
            return cur
        for key, tag in _EPUB_DC.items():
            el = meta.find("dc:%s" % tag, ns)
            if el is not None and (el.text or "").strip():
                cur[key] = el.text.strip()
        return cur

    if action == "read":
        names = {_META_ALIAS[n]: n for n in _META_FIELDS_BY_FORMAT.get("EPUB", [])}
        return {"file": q.name, "format": "EPUB",
                "metadata": {names.get(k, k): v for k, v in read_it(blob).items()},
                "可改字段": _META_FIELDS_BY_FORMAT.get("EPUB", [])}
    allowed = {_META_ALIAS[n] for n in _META_FIELDS_BY_FORMAT.get("EPUB", [])}
    bad = sorted(k for k in want if k not in allowed)
    if bad:
        raise RuntimeError("EPUB 改不了这些字段：%s（能改：%s）"
                           % ("、".join(bad), "、".join(_META_FIELDS_BY_FORMAT.get("EPUB", []))))

    def patch_it(b):
        ET.register_namespace("opf", ns["opf"])
        ET.register_namespace("dc", ns["dc"])
        root_el = ET.fromstring(b)
        meta = root_el.find("opf:metadata", ns)
        if meta is None:
            raise RuntimeError("这个 epub 的 .opf 里没有 <metadata>")
        for key, tag in _EPUB_DC.items():
            if key not in want and action != "clear":
                continue
            full = "{%s}%s" % (ns["dc"], tag)
            el = meta.find(full)
            if el is None:
                el = ET.SubElement(meta, full)
            el.text = "" if action == "clear" else str(want.get(key, ""))
        return ET.tostring(root_el, encoding="utf-8", xml_declaration=True)

    return _zip_patch(q, opf, patch_it, out, root, suffix=".epub")


_RTF_KEYS = {"title": "title", "author": "author", "subject": "subject", "company": "company",
             "comment": "doccomm", "keywords": "keywords", "operator": "operator"}


def _rtf_escape(text: str) -> str:
    """RTF 里非 ASCII 要用 `\\'xx`（按**代码页**），中文得写成 `\\uNNNN?` —— 这两条都不能省，
    直接塞 UTF-8 在别的软件里就是乱码。"""
    out = []
    for ch in text:
        code = ord(ch)
        if ch in "{}\\":
            out.append("\\" + ch)
        elif code < 128:
            out.append(ch)
        else:
            signed = code if code < 0x8000 else code - 0x10000
            out.append("\\u%d?" % signed)
    return "".join(out)


class _Span:
    """只有 `start()` / `end()` 的小壳子——与 `re.Match` 用法一致，省得改调用处。"""

    def __init__(self, a, b):
        self._a, self._b = a, b

    def start(self):
        return self._a

    def end(self):
        return self._b


def _rtf_group(text: str, tag: str):
    """找出 `{<tag> …}` 这一组的**完整范围**（含首尾花括号）。

    ⚠️ 不能用非贪婪正则：`\\info` 里面还套着 `{\\title …}` 这类子组，非贪婪会配到**第一个** `}`
    就停——那样「清空」只清掉一半（判据抓到的）。**花括号计数**才是对的。"""
    at = text.find("{" + tag)
    if at < 0:
        return None
    depth = 0
    i = at
    while i < len(text):
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return _Span(at, i + 1)
        i += 1
    return None


def rtf_metadata(path, *, action="read", data=None, out=None, root: str | None = None):
    """**RTF 的元数据**：文档头里的 `\\info` 组（标题 / 作者 / 主题 / 公司 / 备注 / 关键词 / 操作员）。"""
    q = in_path(path, root)
    if q.suffix.lower().lstrip(".") != "rtf":
        raise RuntimeError("这一支只吃 .rtf")
    raw = q.read_text(encoding="latin-1", errors="replace")
    want = _meta_parse(data)

    def read_cur(text):
        cur = {}
        for key, tag in _RTF_KEYS.items():
            m = re.search(r"\{\\%s\b(.*?)\}" % tag, text, re.S)
            if not m:
                continue
            body = m.group(1)
            body = re.sub(r"\\u(-?\d+)\?", lambda x: chr(int(x.group(1)) % 65536), body)
            body = body.replace("\\{", "{").replace("\\}", "}").replace("\\\\", "\\")
            if body.strip():
                cur[key] = body.strip()
        return cur

    if action == "read":
        names = {_META_ALIAS[n]: n for n in _META_FIELDS_BY_FORMAT.get("RTF", [])}
        return {"file": q.name, "format": "RTF",
                "metadata": {names.get(k, k): v for k, v in read_cur(raw).items()},
                "可改字段": _META_FIELDS_BY_FORMAT.get("RTF", [])}
    allowed = {_META_ALIAS[n] for n in _META_FIELDS_BY_FORMAT.get("RTF", [])}
    bad = sorted(k for k in want if k not in allowed)
    if bad:
        raise RuntimeError("RTF 改不了这些字段：%s（能改：%s）"
                           % ("、".join(bad), "、".join(_META_FIELDS_BY_FORMAT.get("RTF", []))))

    old_info = _rtf_group(raw, "\\info")
    pairs = []
    for key, tag in _RTF_KEYS.items():
        if key in want:
            pairs.append("{\\%s %s}" % (tag, _rtf_escape(str(want[key]))))
    if not pairs and action != "clear":
        raise RuntimeError("没给要改的字段")
    new_info = "{\\info " + "".join(pairs) + "}" if pairs else ""
    if old_info:
        raw = raw[:old_info.start()] + new_info + raw[old_info.end():]
    else:
        # 没有 \info 就插在第一个 '{' 之后（RTF 的头部组）
        raw = raw.replace("{", "{" + new_info, 1)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_元数据.rtf" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    dst.write_text(raw, encoding="latin-1", errors="replace")
    return str(dst)


def zip_comment(path, *, action="read", comment=None, out=None, root: str | None = None):
    """**ZIP 的归档注释**（不是里面文件的注释）：一句话写在包上。"""
    import zipfile

    q = in_path(path, root)
    if q.suffix.lower() != ".zip":
        raise RuntimeError("这一支只吃 .zip")
    with zipfile.ZipFile(str(q)) as z:
        old = (z.comment or b"").decode("utf-8", "replace")
        if action == "read":
            return {"file": q.name, "format": "ZIP 注释", "metadata": {"备注": old} if old else {},
                    "可改字段": ["备注"]}
        items = {n: z.read(n) for n in z.namelist()}
        infos = {i.filename: i for i in z.infolist()}
    text = "" if action == "clear" else str(comment or "").encode("utf-8")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_注释.zip" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    with zipfile.ZipFile(str(dst), "w", zipfile.ZIP_DEFLATED) as z:
        for n, b in items.items():
            # 尽量保留原来的压缩方式与时间戳
            z.writestr(infos[n], b)
        z.comment = text if isinstance(text, bytes) else text.encode("utf-8")
    return str(dst)


_ID3_TEXT = {"title": "TIT2", "author": "TPE1", "album": "TALB", "created": "TDRC",
             "genre": "TCON", "comment": "TCOM", "software": "TSSE", "label": "TPUB"}
_ID3_ALIAS = {"专辑": "album", "流派": "genre", "音轨": "track"}


def _id3_decode(blob: bytes) -> dict:
    cur = {}
    pos = 10
    while pos + 10 <= len(blob):
        fid = blob[pos:pos + 4].decode("latin-1")
        if not fid.strip("\x00 "):
            break
        size = int.from_bytes(blob[pos + 4:pos + 8], "big")
        body = blob[pos + 10:pos + 10 + size]
        if fid in _ID3_TEXT.values() and body:
            enc = body[0]
            text = body[1:]
            try:
                cur[fid] = text.decode({0: "latin-1", 1: "utf-16", 2: "utf-16-be", 3: "utf-8"}.get(enc, "utf-8"),
                                       "replace").rstrip("\x00")
            except Exception:                                  # noqa: BLE001
                pass
        pos += 10 + size
    return cur


def mp3_metadata(path, *, action="read", data=None, out=None, root: str | None = None):
    """**MP3 的 ID3 标签**：标题 / 作者 / 专辑 / 年份 / 流派 / 备注 / 软件 / 出版者。

    ⚠️ 手写 ID3v2.4 的文本帧（不引第三方库）。**只碰开头的标签区**，音频数据一个字节不动——
    所以不会把歌弄坏。"""
    q = in_path(path, root)
    if q.suffix.lower() not in (".mp3", ".id3"):
        raise RuntimeError("这一支只吃 .mp3")
    raw = q.read_bytes()
    want = _meta_parse(data)
    for k in list(want):
        if k in _ID3_ALIAS:
            want[_ID3_ALIAS[k]] = want.pop(k)
    has_id3 = raw[:3] == b"ID3"
    old_size = 0
    if has_id3:
        old_size = 10 + int.from_bytes(bytes([raw[6] & 0x7F, raw[7] & 0x7F, raw[8] & 0x7F, raw[9] & 0x7F]), "big")
    audio = raw[old_size:]

    if action == "read":
        cur = _id3_decode(raw[:old_size]) if has_id3 else {}
        # 给**中文名**（按 MP3 那一栏的字段清单反查）——别把规范键 `title` 这种露到屏幕上
        cn_of = {_META_ALIAS[n]: n for n in _META_FIELDS_BY_FORMAT["MP3"]}
        names = {fid: cn_of.get(k, k) for k, fid in _ID3_TEXT.items()}
        return {"file": q.name, "format": "MP3（ID3）",
                "metadata": {names.get(k, k): v for k, v in cur.items()},
                "可改字段": _META_FIELDS_BY_FORMAT.get("MP3", [])}
    allowed = {_META_ALIAS[n] for n in _META_FIELDS_BY_FORMAT.get("MP3", [])}
    bad = sorted(k for k in want if k not in allowed)
    if bad:
        raise RuntimeError("MP3 改不了这些字段：%s（能改：%s）"
                           % ("、".join(bad), "、".join(_META_FIELDS_BY_FORMAT.get("MP3", []))))
    frames = b""
    keep = {} if action == "clear" else want
    for key, fid in _ID3_TEXT.items():
        if key not in keep:
            continue
        body = b"\x03" + str(keep[key]).encode("utf-8")     # 3 = UTF-8（ID3v2.4）
        frames += fid.encode("ascii") + len(body).to_bytes(4, "big") + b"\x00\x00" + body
    if not frames:
        tag = b""
    else:
        # ⚠️ ID3 的长度是**同步安全整数**（每字节只用 7 位）——按普通整数写会毁掉整个标签
        size = len(frames)
        sync = bytes([(size >> 21) & 0x7F, (size >> 14) & 0x7F, (size >> 7) & 0x7F, size & 0x7F])
        tag = b"ID3\x04\x00\x00" + sync + frames
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_元数据.mp3" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    dst.write_bytes(tag + audio)
    return str(dst)


def rename_files(paths, *, mode="prefix", value="", start=1, root: str | None = None):
    """**就地改文件名**（只改名字：不换目录、**不改后缀**）。

    `mode`：`prefix` 加前缀 / `suffix` 加后缀（加在**扩展名前**）/ `sequence` 按序号
    （`value` 当前缀，从 `start` 起，两位补零）/ `replace` 查找替换（`value` 写成「旧=>新」）。

    ⚠️ 三条硬规矩，都是「改坏了不好撤」的那种：
      ① **不改后缀**——后缀一动，预览/分享那几张类型表就对不上了；
      ② **不覆盖已有文件**：目标名已经存在就跳过，并把原因报出来（不是默默盖掉）；
      ③ 这一批里**新名字之间也不许撞**（否则等于自己覆盖自己）。

    返回 `{"renamed": [新路径…], "skipped": [「名字：原因」…], "count": n}`——有跳过的也能看得见。"""
    items = [in_path(p, root) for p in (paths or [])]
    if not items:
        raise RuntimeError("没给要改名的文件")
    mode = str(mode or "prefix")
    if mode not in ("prefix", "suffix", "sequence", "replace"):
        raise RuntimeError("mode 只能是 prefix / suffix / sequence / replace（现在是 %s）" % mode)
    old = new = ""
    if mode == "replace":
        if "=>" not in str(value):
            raise RuntimeError("查找替换要写成「旧=>新」（比如 草稿=>定稿）")
        old, new = str(value).split("=>", 1)
        if not old:
            raise RuntimeError("「旧」不能是空的")

    seq = max(1, int(start or 1))
    plan: list[tuple[pathlib.Path, pathlib.Path | None, str | None]] = []
    for q in items:
        stem, suf = q.stem, q.suffix
        if mode == "prefix":
            name = "%s%s%s" % (value, stem, suf)
        elif mode == "suffix":
            name = "%s%s%s" % (stem, value, suf)
        elif mode == "sequence":
            name = "%s%02d%s" % (value, seq, suf)
            seq += 1
        else:
            name = "%s%s" % (stem.replace(old, new), suf)
        if name == q.name:
            plan.append((q, None, "名字没变"))
        elif not pathlib.Path(name).stem:
            plan.append((q, None, "改完就没有名字了"))
        else:
            plan.append((q, q.parent / name, None))

    skipped: list[str] = []
    taken: dict[str, pathlib.Path] = {}
    todo: list[tuple[pathlib.Path, pathlib.Path]] = []
    for q, dst, why in plan:
        if dst is None:
            skipped.append("%s：%s" % (q.name, why))
            continue
        if dst.exists():
            skipped.append("%s：%s 已经存在" % (q.name, dst.name))
            continue
        key = str(dst).lower()
        if key in taken:
            skipped.append("%s：%s 和「%s」要改成同一个名字" % (q.name, dst.name, taken[key].name))
            continue
        taken[key] = q
        todo.append((q, dst))

    renamed: list[str] = []
    for q, dst in todo:
        q.rename(dst)                       # 同目录改名；目标已存在时 Windows 自己会抛，不会盖
        renamed.append(str(dst))
    if not renamed:
        raise RuntimeError("一份都没改成——" + "；".join(skipped[:4]))
    return {"renamed": renamed, "skipped": skipped, "count": len(renamed)}


def scan_to_word(path, *, out=None, root: str | None = None, dpi: int = 200, max_pages: int = 100):
    """**扫描件 / 图片 → 可编辑 Word**（按坐标重建版面）。

    入口是 **OCR**（RapidOCR——PaddleOCR 那批模型转成 ONNX，随包、纯 CPU、Apache-2.0），
    所以这一支天生只适合**没有文字层的**扫描件与照片。**文本型 PDF 请走「PDF 转 Word」**
    （搬文字层、字号照抄，逐字准确且快得多）。
    （矢量、更快也更准），别用这一支绕远路。

    ⚠️ 两条期望要说在前面：
      · **质量上限＝OCR 的质量**，看不清的字它认不出（返回里会报「没认出字」的页）；
      · 重建出来的是**版面近似**（段落、字号、缩进、对齐按坐标还原），不是像素级还原——
        想「一模一样」的只有商业引擎，这条路线做不到。

    ⚠️ **返回的是产出路径（字符串）**——与这一族其它 op 一致；界面那条只认路径，
    返回字典会被当成 `[object Object]` 丢掉（真机走查抓到的：引擎成功、产出却不进「已生成」）。
    「哪几页没认出字」不靠返回值报——那种页在 docx 里就地写了「（这一页没认出文字）」。
    """
    # ⚠️ 后缀先判、再 `in_path`：后者第一步是「文件在不在」，文件不存在时会把
    #    「这支不吃这种格式」这句更有用的话盖掉（判据抓到的）
    ext = pathlib.Path(str(path)).suffix.lower()
    if ext not in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif"):
        raise RuntimeError("这一支只吃 PDF 与常见图片（现在是 %s）" % ext)
    q = in_path(path, root)

    try:
        from rapidocr_onnxruntime import RapidOCR
    except Exception as e:                                     # noqa: BLE001
        raise RuntimeError("这一支要随包的 OCR 引擎（rapidocr-onnxruntime），当前运行时里没有：%s" % e)

    from PIL import Image

    # ① 每页先变成位图（PDF 逐页渲染；图片直接用）
    shots = []          # [(PIL 图, 原始宽 px, 原始高 px)]
    if ext == ".pdf":
        pdfium = _pdfium()
        raster = pdfium.PdfDocument(str(q))
        try:
            total = min(len(raster), max(1, int(max_pages or 100)))
            scale = max(1.0, float(dpi) / 72.0)
            for i in range(total):
                bitmap = raster[i].render(scale=scale)
                try:
                    shots.append(bitmap.to_pil().convert("RGB"))
                finally:
                    bitmap.close()
        finally:
            raster.close()
    else:
        with Image.open(str(q)) as im:
            shots.append(im.convert("RGB"))

    engine = RapidOCR()
    out_pages = []      # 每页：[(文字, (x0,y0,x1,y1), 行高 px)]
    empty_pages = []
    for idx, shot in enumerate(shots):
        import numpy as np

        res, _elapse = engine(np.asarray(shot))
        rows = []
        for item in (res or []):
            box, text = item[0], str(item[1])
            if not text.strip():
                continue
            xs = [float(p[0]) for p in box]
            ys = [float(p[1]) for p in box]
            rows.append((text.strip(), (min(xs), min(ys), max(xs), max(ys))))
        rows.sort(key=lambda r: (r[1][1], r[1][0]))            # 先上后下、再左到右
        if not rows:
            empty_pages.append(idx + 1)
        out_pages.append(rows)

    # ② 按坐标重建 docx：段落 = 竖直相邻、左边齐的一串行
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Cm, Emu, Pt

    doc = Document()
    sec = doc.sections[0]
    sec.top_margin = sec.bottom_margin = Cm(2.0)
    sec.left_margin = sec.right_margin = Cm(2.0)
    # ⚠️ python-docx 里 `Length - Length` 得到的是**裸 int**（EMU），没有 `.pt` ——
    #    得再包回 `Emu` 才能换算（判据一跑就抓到了）
    text_w_pt = Emu(int(sec.page_width) - int(sec.left_margin) - int(sec.right_margin)).pt

    total_lines = 0
    for pno, rows in enumerate(out_pages):
        if pno:
            doc.add_page_break()
        if not rows:
            doc.add_paragraph("（这一页没认出文字）")
            continue
        page_w = float(shots[pno].width)
        page_h = float(shots[pno].height)
        # 图片像素 → 纸面：整幅图映射到正文区的宽度，纵向按同一比例（保相对位置）
        k = text_w_pt / max(page_w, 1.0)

        groups = []           # [ [行, ...], ... ]
        for text, (x0, y0, x1, y1) in rows:
            h = max(1.0, y1 - y0)
            if groups:
                prev = groups[-1][-1][1]
                prev_h = max(1.0, prev[3] - prev[1])
                gap = y0 - prev[3]
                # 同一段：竖直间距不超过半行，且左边没有大跳（缩进变化 ≤ 2 个字宽）
                if gap <= prev_h * 0.6 and abs(x0 - prev[0]) <= prev_h * 2.0:
                    groups[-1].append((text, (x0, y0, x1, y1)))
                    continue
            groups.append([(text, (x0, y0, x1, y1))])

        for grp in groups:
            para = doc.add_paragraph()
            first = grp[0][1]
            heights = [max(1.0, b[3] - b[1]) for _t, b in grp]
            size_pt = max(7.0, min(28.0, sum(heights) / len(heights) * k))
            left_pt = max(0.0, first[0] * k)
            right_pt = max(b[2] for _t, b in grp) * k
            center_pt = (first[0] + first[2]) / 2.0 * k
            # 对齐：中线贴正文区中线 → 居中；右沿贴正文区右沿且左边空得多 → 右对齐
            if abs(center_pt - text_w_pt / 2.0) < text_w_pt * 0.04 and left_pt > text_w_pt * 0.1:
                para.alignment = WD_ALIGN_PARAGRAPH.CENTER
            elif right_pt > text_w_pt * 0.96 and left_pt > text_w_pt * 0.35:
                para.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            else:
                # 左缩进用**首行缩进**表达：Word 里还能自己调，比整段左缩进好改
                para.paragraph_format.first_line_indent = Pt(left_pt)
            para.paragraph_format.space_after = Pt(2)
            para.paragraph_format.line_spacing = 1.0
            run = para.add_run("".join(t for t, _b in grp))
            run.font.size = Pt(size_pt)
            total_lines += len(grp)

    target = pathlib.Path(str(out)) if out else q.parent / ("%s_可编辑.docx" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    doc.save(str(dst))
    if empty_pages:
        # 只写进引擎日志：返回值要留给界面（见 docstring）
        print("scan-to-word: %d 页没认出文字（%s）" % (len(empty_pages), empty_pages), flush=True)
    return str(dst)


# ── 扫描件 → Excel：表格定位 + 表结构识别 ────────────────────────────────────
#
# 三件套分工（都是随包 ONNX，纯 CPU、离线）：
#   · **RapidLayout**（`pp_layout_table`，7 MB）—— 在整页上**找到表格**那块区域。
#     注意它只做「有没有表、在哪」，给的是**区域框**，不给行列。
#   · **RapidOCR** —— 表里的字（用的就是本文件一直在用的那个引擎）。
#   · **RapidTable**（`ppstructure_zh`，SLANet，7.8 MB）—— 表**结构**：行列怎么切、
#     哪些格子被合并，最后给一段带文字的 HTML 表。
#
# ⚠️ 顺序不能反：SLANet 吃的是**裁好的表格图**，整页喂进去它只会当成一张畸形的表。
#    所以「先定位、再裁、再认结构」这三步一步都不能省。
#
# ⚠️ **模型随包、不联网**：两个 .onnx 由 `resources/scripts/setup-table-models.mjs` 取到
#    `office_service/models/`。少了它们直接报清楚，**不让这两个库去 ModelScope 下**
#    （它们默认会自己下，离线环境就挂在那儿）。
_SCAN_TABLE_MODELS = pathlib.Path(__file__).resolve().parent / "models"
_TABLE_DETECT_ONNX = _SCAN_TABLE_MODELS / "layout_table.onnx"
_TABLE_STRUCT_ONNX = _SCAN_TABLE_MODELS / "ch_ppstructure_mobile_v2_SLANet.onnx"


def _html_table_to_grid(html: str) -> list:
    """把 `<table>` 摊成二维表：**rowspan / colspan 一律展开**，被占掉的格子补空串。

    只认结构标签，不引第三方解析器（stdlib 的 `HTMLParser` 够用）。
    """
    from html.parser import HTMLParser

    class _P(HTMLParser):
        def __init__(self):
            super().__init__()
            self.rows, self.row, self.cell = [], None, None

        def handle_starttag(self, tag, attrs):
            a = dict(attrs)
            if tag == "tr":
                self.row = []
            elif tag in ("td", "th"):
                try:
                    rs = max(1, int(a.get("rowspan") or 1))
                    cs = max(1, int(a.get("colspan") or 1))
                except (TypeError, ValueError):
                    rs = cs = 1
                self.cell = {"text": "", "rs": rs, "cs": cs}

        def handle_endtag(self, tag):
            if tag in ("td", "th") and self.cell is not None and self.row is not None:
                self.row.append(self.cell)
                self.cell = None
            elif tag == "tr" and self.row is not None:
                self.rows.append(self.row)
                self.row = None

        def handle_data(self, data):
            if self.cell is not None:
                self.cell["text"] += data

    p = _P()
    p.feed(html or "")
    if p.row is not None:                     # 没闭合的最后一个 <tr>
        p.rows.append(p.row)

    # 展开合并格：逐行铺，遇到已被上面 rowspan 占住的列就跳过
    grid, occupied = [], {}
    for r, cells in enumerate(p.rows):
        line = []
        c = 0
        for cell in cells:
            while occupied.get((r, c)):
                line.append("")
                c += 1
            text = re.sub(r"\s+", " ", str(cell["text"])).strip()
            line.append(text)
            for dr in range(cell["rs"]):
                for dc in range(cell["cs"]):
                    if dr or dc:
                        occupied[(r + dr, c + dc)] = True
            for _ in range(cell["cs"] - 1):
                line.append("")
            c += cell["cs"]
        if line:
            grid.append(line)
    width = max((len(r) for r in grid), default=0)
    return [r + [""] * (width - len(r)) for r in grid]     # 补齐成矩形，写 xlsx 才整齐


def scan_to_excel(path, *, out=None, root: str | None = None, dpi: int = 200, max_pages: int = 50):
    """**扫描件 / 图片 → Excel**：页面上找到表格、认出行列与合并格，写成 xlsx。

    **一张表一个工作表**（`表1`、`表2`…，跨页连续编号）。一页里几张表就出几张。

    ⚠️ 期望说清楚：
      · 只吃**表格**——正文段落不进 Excel（要正文走「扫描件转 Word」）；
      · 认的是**有线表格**为主，无线表格结构识别会飘；
      · 表里看不清的字照样认不出（质量上限还是 OCR 的质量）。

    ⚠️ **返回产出路径（字符串）**——与这一族其它 op 一致；界面那条只认路径。
    """
    ext = pathlib.Path(str(path)).suffix.lower()
    if ext not in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif"):
        raise RuntimeError("这一支只吃 PDF 与常见图片（现在是 %s）" % ext)
    if not (_TABLE_DETECT_ONNX.is_file() and _TABLE_STRUCT_ONNX.is_file()):
        raise RuntimeError("这一支要随包的表格模型（office_service/models/ 下两个 .onnx）——"
                           "跑 resources/scripts/setup-table-models.mjs 取一下")
    q = in_path(path, root)

    try:
        from rapid_layout import RapidLayout
        from rapid_table import RapidTable, RapidTableInput
        from rapid_table.utils.typings import ModelType as _TM
        from rapidocr_onnxruntime import RapidOCR
    except Exception as e:                                     # noqa: BLE001
        raise RuntimeError("这一支要随包的表格三件套（rapid-layout / rapid-table / rapidocr），"
                           "当前运行时里缺：%s" % e)

    import numpy as np
    from PIL import Image

    # ① 每页变位图（与扫描件转 Word 同一条路）
    shots = []
    if ext == ".pdf":
        pdfium = _pdfium()
        raster = pdfium.PdfDocument(str(q))
        try:
            total = min(len(raster), max(1, int(max_pages or 50)))
            scale = max(1.0, float(dpi) / 72.0)
            for i in range(total):
                bitmap = raster[i].render(scale=scale)
                try:
                    shots.append(bitmap.to_pil().convert("RGB"))
                finally:
                    bitmap.close()
        finally:
            raster.close()
    else:
        with Image.open(str(q)) as im:
            shots.append(im.convert("RGB"))

    # ⚠️ 门限别用缺省的 0.5：表格框会被滤掉（版面那一支栽过同样的跟头）
    lay = RapidLayout(model_type="pp_layout_table",
                      model_dir_or_path=str(_TABLE_DETECT_ONNX), conf_thresh=0.3)
    # ⚠️ `model_type` 在这两个库里行为不一致：rapid_layout 认字符串、rapid_table **只认枚举**
    #    （传字符串会以 `'str' object has no attribute 'value'` 炸在构造里）
    tab = RapidTable(RapidTableInput(model_type=_TM.PPSTRUCTURE_ZH,
                                     model_dir_or_path=str(_TABLE_STRUCT_ONNX), use_ocr=True))
    ocr = RapidOCR()

    sheets = []                                  # [(表号, 二维表)]
    for pno, shot in enumerate(shots):
        page = np.asarray(shot)
        out_lay = lay(page)
        boxes = [[float(v) for v in b] for c, b in
                 zip(list(out_lay.class_names or []), list(out_lay.boxes or []))
                 if "table" in str(c).lower()]
        if not boxes:
            continue
        # 同一页多张表按「先上后下、再左到右」编号，跟人读的顺序一致
        boxes.sort(key=lambda b: (b[1], b[0]))
        for b in boxes:
            x0, y0, x1, y1 = (int(round(v)) for v in b)
            x0, y0 = max(0, x0), max(0, y0)
            x1, y1 = min(shot.width, x1), min(shot.height, y1)
            if x1 - x0 < 8 or y1 - y0 < 8:
                continue
            crop = page[y0:y1, x0:x1]
            res, _elapse = ocr(crop)
            if not res:
                continue                          # 这块里一个字都没认出来 ⇒ 不是表
            ocr_result = [np.array([i[0] for i in res], dtype="float32"),
                          [str(i[1]) for i in res],
                          [float(i[2]) for i in res]]
            got = tab([crop], ocr_results=[ocr_result])
            html = (got.pred_htmls or [""])[0]
            grid = _html_table_to_grid(html)
            if not grid or not any(any(c for c in row) for row in grid):
                continue
            sheets.append(grid)

    if not sheets:
        raise RuntimeError("这份文件里没找到表格（要正文请走「扫描件转 Word」）")

    from openpyxl import Workbook

    wb = Workbook()
    wb.remove(wb.active)                          # 默认那张空表不要
    for i, grid in enumerate(sheets, start=1):
        ws = wb.create_sheet("表%d" % i)
        for row in grid:
            ws.append(row)
    target = pathlib.Path(str(out)) if out else q.parent / ("%s_表格.xlsx" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    wb.save(str(dst))
    return str(dst)


def pdf_to_pptx(path, *, pages=None, dpi=150, out=None, root: str | None = None) -> str:
    """**PDF → PPTX**：**一页一张幻灯片**，内容就是**原页的图**，铺满整张幻灯片。

    幻灯片尺寸**跟着 PDF 页面的尺寸走**（页多宽，幻灯片就多宽）——所以是**原样比例**，
    不是把 A4 硬塞进 16:9。

    ⚠️ 期望说在前面：**幻灯片里的字不能改**，它就是图。想要「能改的字」得走另一条路
    （抽文字层再按坐标摆文本框），而那种做法一是位置字号全靠猜、二是**扫描件没有文字层
    ⇒ 整页空白**。这一支换来的是**版式 100% 还原**，且扫描件、图文混排、公式图表一视同仁。

    ⚠️ 为什么不用随包的 LibreOffice：那条桥（`lobridge`）的转换矩阵只放**同族 + →pdf**，
    `pdf → pptx` 实测直接回 `unsupported-format`（连 `pdf → docx` 都不认——PDF 不是它的
    源格式族）。所以这一支是自己搭的。

    ⚠️ **返回产出路径（字符串）**——与这一族其它 op 一致；界面那条只认路径。
    """
    q = in_path(path, root)

    import pypdfium2 as pdfium
    from io import BytesIO
    from pptx import Presentation
    from pptx.util import Emu

    doc = pdfium.PdfDocument(str(q))
    try:
        picks = parse_pages(pages, len(doc), "pages")
        if not picks:
            raise RuntimeError("没选到要转的页")
        if len(picks) > 500:
            raise RuntimeError("一次最多转 500 页（现在选了 %d 页）" % len(picks))

        # ① 幻灯片尺寸 = 第一页的尺寸（1pt = 12700 EMU，PDF 的点数直接拿来用）
        w_pt, h_pt = doc[picks[0]].get_size()
        prs = Presentation()
        prs.slide_width = Emu(int(round(float(w_pt) * 12700)))
        prs.slide_height = Emu(int(round(float(h_pt) * 12700)))
        blank = prs.slide_layouts[6]                       # 默认模板里第 7 个是「空白版式」

        scale = max(0.2, float(dpi or 150) / 72.0)
        for i in picks:
            bitmap = doc[i].render(scale=scale)
            try:
                pil = bitmap.to_pil().convert("RGB")
            finally:
                bitmap.close()
            slide = prs.slides.add_slide(blank)
            buf = BytesIO()                                # 不落临时文件，直接喂流
            pil.save(buf, format="PNG")
            buf.seek(0)
            # 页面比例与幻灯片一致时 k 正好把两边铺满；万一某页比例不同（PDF 里混着不同纸张），
            # 就按「装得下」缩并居中——宁可有留白，也不把版面拉变形。
            k = min(prs.slide_width / float(pil.width), prs.slide_height / float(pil.height))
            w_emu, h_emu = int(pil.width * k), int(pil.height * k)
            slide.shapes.add_picture(
                buf, Emu(int((prs.slide_width - w_emu) / 2)), Emu(int((prs.slide_height - h_emu) / 2)),
                width=Emu(w_emu), height=Emu(h_emu))
    finally:
        doc.close()

    target = pathlib.Path(str(out)) if out else q.parent / ("%s.pptx" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    prs.save(str(dst))
    return str(dst)


# ── 解压 ─────────────────────────────────────────────────────────────────────
#
# 与 `pack_zip` 一对。zip 走 zipfile、tar 那一族走 tarfile，都是 stdlib，不引依赖。
_UNPACK_SUFFIXES = (".zip", ".tar", ".tgz", ".tar.gz", ".gz")


def unpack_archive(path, *, out_dir=None, root: str | None = None):
    """**解压**（zip / tar / tar.gz / tgz）到源文件旁边的**同名文件夹**。

    返回**解出来的文件路径列表**（与拆分那几支一致——界面按「产出」逐条列出来、能点开看）。
    ⚠️ **防路径穿越**：压缩包里带 `..` 或绝对路径的条目一律跳过。那是压缩包能对磁盘做的
    最坏的一件事（解到别的目录去、覆盖掉不该碰的文件），而 zip 的目录名本来就不受我们控制。
    """
    import tarfile
    import zipfile

    q = in_path(path, root)
    name = q.name.lower()
    if not name.endswith(_UNPACK_SUFFIXES):
        raise RuntimeError("这一支吃 zip / tar / tar.gz / tgz（现在是 %s）" % q.suffix)

    base = pathlib.Path(str(out_dir)) if out_dir else q.parent
    target = base / ("%s_解压" % q.stem)
    n = 2
    while target.exists():                       # 不覆盖已有的同名目录
        target = base / ("%s_解压 (%d)" % (q.stem, n))
        n += 1
    target.mkdir(parents=True)
    dest = target.resolve()

    def _safe(member):
        """这一条解出来会不会跑到目标文件夹外面去。"""
        p = (dest / member).resolve()
        return p == dest or dest in p.parents

    made = []
    if name.endswith((".tar", ".tgz", ".tar.gz", ".gz")):
        with tarfile.open(str(q), "r:*") as tf:
            for m in tf.getmembers():
                if m.isfile() and not _safe(m.name):
                    continue
                if not _safe(m.name):
                    continue
                tf.extract(m, str(target), filter="data")   # `data` 过滤器本身就挡穿越（3.12+）
                if m.isfile():
                    made.append(str(target / m.name))
    else:
        with zipfile.ZipFile(str(q)) as zf:
            for info in zf.infolist():
                if info.is_dir() or not _safe(info.filename):
                    continue
                zf.extract(info, str(target))
                made.append(str(target / info.filename))

    if not made:
        raise RuntimeError("这个压缩包里没有可解出来的文件")
    return made


# ── 二维码识别 ───────────────────────────────────────────────────────────────
#
# 与 `qr_code`（生成）一对。用 opencv 自带的那支（`cv2` 本来就随包——识别那半其实是白送的）。


def _qr_text(raw: str) -> str:
    """把 cv2 给的 str 修回来。

    ⚠️ `cv2.QRCodeDetector` 返回的 str 是**按单字节码点**给的：二维码里的非 ASCII 内容
    （中文）直接用它就是乱码（实测 `https://…/工具箱` → `https://…/\\x8dH\\x8bï\\x94`）。
    字节是好的，所以按 latin-1 逐字节拿回来、换几种常见编码重解一遍：
    **utf-8 优先**（现在的主流写法），不行再退到 shift_jis / gbk / big5。
    """
    try:
        raw_bytes = raw.encode("latin-1")          # 逐字节取回（不是真 str 的话会抛，见下）
    except UnicodeEncodeError:
        return raw                                  # 本来就是真 str（纯 ASCII 或 cv2 解对了）
    for enc in ("utf-8", "shift_jis", "gbk", "big5"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw


def qr_decode(path, *, out=None, root: str | None = None) -> str:
    """**二维码识别**：一张图里的二维码 → 文本（一张图里多个就一行一个）。

    产物是一份 .txt，与「图片识字」那支同一个形状。
    ⚠️ 认不出就**报错说清**，不产空文件——「扫了个空」和「这图里没有码」是两件事。
    """
    q = in_path(path, root)
    try:
        import cv2
        import numpy as np
        from PIL import Image
    except Exception as e:                                     # noqa: BLE001
        raise RuntimeError("这一支要随包的 opencv 与 Pillow，当前运行时里缺：%s" % e)

    with Image.open(str(q)) as im:
        arr = np.asarray(im.convert("RGB"))
    det = cv2.QRCodeDetector()
    # 先试「一张里多个」，不行再退回「整图一个」（两条 API 覆盖的场景不一样）
    texts = []
    try:
        ok, info, _pts, _ = det.detectAndDecodeMulti(arr)
        if ok:
            texts = [_qr_text(t) for t in info if t]
    except Exception:                                          # noqa: BLE001
        pass
    if not texts:
        one, _pts, _ = det.detectAndDecode(arr)
        if one:
            texts = [_qr_text(one)]
    if not texts:
        raise RuntimeError("这张图里没找到二维码（换一张更清楚、或码没被裁掉一半）")

    target = pathlib.Path(str(out)) if out else q.parent / ("%s_二维码.txt" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    dst.write_text("\n".join(texts) + "\n", encoding="utf-8")
    return str(dst)


# ── Markdown → Word ──────────────────────────────────────────────────────────
#
# 这一支是把「转 Markdown」那四支接回 Office 的那半：有 docx/pdf/pptx/xlsx → md，
# 却没有一条反向的 ⇒ PDF 转 Markdown 之后就没路走了（`scan_to_word` 的 docstring 还一直
# 指着一条并不存在的「PDF 转 Word」）。**朴素版**：认标题/段落/列表/表格/围栏代码/引文
# 与行内粗斜体，不认嵌套与脚注——与 `pptx_from_outline` 同一档。

def _md_runs(para, text):
    """行内：`**粗**` / `*斜*` / `` `代码` `` 拆成 run（朴素版：不嵌套、不认转义）。"""
    for piece in re.split(r"(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)", text):
        if not piece:
            continue
        if piece.startswith("**") and piece.endswith("**") and len(piece) > 4:
            para.add_run(piece[2:-2]).bold = True
        elif piece.startswith("`") and piece.endswith("`") and len(piece) > 2:
            run = para.add_run(piece[1:-1])
            run.font.name = "Consolas"
        elif piece.startswith("*") and piece.endswith("*") and len(piece) > 2:
            para.add_run(piece[1:-1]).italic = True
        else:
            para.add_run(piece)


def markdown_to_docx(path, *, out=None, root: str | None = None) -> str:
    """**Markdown → Word**（朴素版）：标题、段落、列表、表格、围栏代码、引文、行内粗细体。

    ⚠️ 期望说清：这是**朴素版**——不还原复杂嵌套、不认脚注/HTML 片段，也不做分页控制。
    它要解的是「有一份 md，想变回一份能改的 Word」这件事，不是「像素级还原某个渲染器」。
    """
    q = in_path(path, root)
    if q.suffix.lower().lstrip(".") not in ("md", "markdown", "mdown", "mkd"):
        raise RuntimeError("这一支只吃 .md（现在是 %s）" % q.suffix)

    from docx import Document
    from docx.shared import Cm

    doc = Document()
    lines = q.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n").split("\n")
    i = 0
    while i < len(lines):
        s = lines[i].strip()
        if not s:
            i += 1
            continue

        # 围栏代码块
        if s.startswith("```"):
            i += 1
            buf = []
            while i < len(lines) and not lines[i].strip().startswith("```"):
                buf.append(lines[i])
                i += 1
            i += 1
            run = doc.add_paragraph().add_run("\n".join(buf))
            run.font.name = "Consolas"
            continue

        # 标题
        m = re.match(r"^(#{1,6})\s+(.*)$", s)
        if m:
            doc.add_heading(m.group(2).strip(), level=len(m.group(1)))
            i += 1
            continue

        # 分隔线：给一个空段当留白（画真横线要自己写 XML，朴素版不做）
        if re.match(r"^(-{3,}|\*{3,}|_{3,})$", s):
            doc.add_paragraph()
            i += 1
            continue

        # 表格：`| a | b |` 后面跟一行 `|---|---|`
        if s.startswith("|") and i + 1 < len(lines) and re.match(r"^\|[\s:|-]+\|$", lines[i + 1].strip()):

            def _cells(row):
                return [c.strip() for c in row.strip().strip("|").split("|")]

            head = _cells(lines[i])
            i += 2
            body = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                body.append(_cells(lines[i]))
                i += 1
            width = max([len(head)] + [len(r) for r in body])
            table = doc.add_table(rows=1, cols=width)
            table.style = "Table Grid"
            for c in range(width):
                cell = table.rows[0].cells[c]
                cell.text = ""
                _md_runs(cell.paragraphs[0], head[c] if c < len(head) else "")
                for run in cell.paragraphs[0].runs:
                    run.bold = True
            for row in body:
                cells = table.add_row().cells
                for c in range(width):
                    cells[c].text = ""
                    _md_runs(cells[c].paragraphs[0], row[c] if c < len(row) else "")
            continue

        # 列表：连着几行算一组（有序 / 无序）
        m = re.match(r"^(\d+)[.)]\s+(.*)$", s)
        if m or re.match(r"^[-*+]\s+", s):
            ordered = bool(m)
            while i < len(lines):
                cur = lines[i].strip()
                mm = re.match(r"^(\d+)[.)]\s+(.*)$", cur)
                if ordered and mm:
                    body_text = mm.group(2)
                elif (not ordered) and re.match(r"^[-*+]\s+", cur):
                    body_text = re.sub(r"^[-*+]\s+", "", cur)
                else:
                    break
                try:
                    para = doc.add_paragraph(style="List Number" if ordered else "List Bullet")
                except KeyError:                                # 模板里没这个样式就别硬套
                    para = doc.add_paragraph()
                    body_text = ("%s. " if ordered else "• ") + body_text
                _md_runs(para, body_text)
                i += 1
            continue

        # 引文
        if s.startswith(">"):
            para = doc.add_paragraph()
            para.paragraph_format.left_indent = Cm(0.8)
            _md_runs(para, s.lstrip("> ").strip())
            i += 1
            continue

        # 普通段落
        para = doc.add_paragraph()
        _md_runs(para, s)
        i += 1

    target = pathlib.Path(str(out)) if out else q.parent / ("%s.docx" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    doc.save(str(dst))
    return str(dst)


# ── 网页 → PDF ───────────────────────────────────────────────────────────────
#
# ⚠️ **工具箱里唯一要联网的一支**：它得去把那页取回来。别的工具一个字节都不出门。
# 引擎用**系统自带的 Edge**（Windows 上必有）无头打印——不引新依赖、效果就是 Chromium 自己的
# 打印（比自写 HTML 渲染靠谱得多）。Chrome 在也认。
_SCAN_BROWSERS = (
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
)


def url_to_pdf(*, url=None, out=None, out_dir=None, root: str | None = None,
               wait_ms: int = 8000) -> str:
    """**网页 → PDF**：拿系统自带的 Edge（或 Chrome）无头打印成一个 PDF。

    ⚠️ **只有这一支要联网**——它必须去把那页取回来；工具箱其余工具一个字节都不出门。
    ⚠️ 只收 `http` / `https`：`file://` 之类一律拒。不收的话它就成了「拿任意本地文件渲染」
    的口子，而这一支的输入是**一段用户给的网址**。
    ⚠️ **纸面用浏览器默认（A4 竖）**：`--print-to-pdf` 没有纸面/横竖的开关（要那些得上
    CDP 的 `Page.printToPDF`，那要再引一个 websocket 库）。页面上写了 `@page` 的会照它走。
    """
    import subprocess
    import tempfile
    import urllib.parse

    if not url or not str(url).strip():
        raise RuntimeError("要给一个网址（http:// 或 https:// 开头）")
    link = str(url).strip()
    if not re.match(r"^https?://", link, re.I):
        raise RuntimeError("只收 http / https 的网址（现在给的是 %s）" % link[:30])

    exe = next((p for p in _SCAN_BROWSERS if pathlib.Path(p).is_file()), None)
    if not exe:
        raise RuntimeError("这台机器上找不到 Edge 或 Chrome —— 这一支靠系统浏览器渲染网页")

    base = pathlib.Path(str(out_dir)) if out_dir else pathlib.Path(tempfile.gettempdir())
    if out:
        target = pathlib.Path(str(out))
    else:
        # 文件名从网址里取：**主机 + 最后一段路径**（去掉 .html 这种后缀）——
        # 整条网址塞进去会得到「网页_127.0.0.1_12646_index.ht.pdf」这种带端口还截断的名字。
        parts = urllib.parse.urlsplit(link)
        tail = [seg for seg in parts.path.split("/") if seg]
        slug = parts.netloc or "页"
        if tail:
            slug += "_" + re.sub(r"\.(html?|php|aspx?|jsp)$", "", tail[-1], flags=re.I)
        target = base / ("网页_%s.pdf" % _safe_name(re.sub(r"[^\w.-]+", "_", slug)[:40], "页"))
    dst = out_path(target, root)

    hold = pathlib.Path(tempfile.mkdtemp(prefix="url2pdf-"))   # 别碰用户的浏览器配置
    try:
        proc = subprocess.run(
            [exe, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
             "--user-data-dir=%s" % hold, "--no-pdf-header-footer",
             "--virtual-time-budget=%d" % max(1000, int(wait_ms or 8000)),
             "--print-to-pdf=%s" % str(dst), link],
            capture_output=True, timeout=180)
        if not dst.is_file() or dst.stat().st_size == 0:
            err = ((proc.stderr or b"").decode("utf-8", "replace")).strip()
            raise RuntimeError("没打印出东西（网址打不开？）：" + (err[-300:] or "浏览器没有产出文件"))
    except subprocess.TimeoutExpired as e:
        raise RuntimeError("网页 180 秒还没打完（页面里有迟迟不结束的东西？）") from e
    finally:
        shutil.rmtree(str(hold), ignore_errors=True)
    return str(dst)


def pdf_to_docx(path, *, pages=None, out=None, root: str | None = None) -> str:
    """**文本型 PDF → Word**：把**文字层**搬进 docx，**字号照抄**、段落按版面并。

    这补的是一条断掉的路：原来只有「PDF 转文本 / 转 Markdown」，`scan_to_word` 的 docstring
    还一直指着一个并不存在的「PDF 转 Word」——用户按提示是找不到的。

    ⚠️ 说清它**不是**什么：
      · 只搬**文字层**——字号照原样、段落按「左沿 + 行距」并，但**图文关系不复原**
        （图、分栏、表格的位置都不管）。要「看着像原件」走「扫描件转 Word」（那条是版面重建）。
      · **扫描件（没有文字层）会报错说清**，并指去「扫描件转 Word」——不产一份空白 Word。

    并段判据与别处同一条口径：**缩进了** / **上一行明显短** / **行距比常规大一截** ⇒ 新段。
    """
    q = in_path(path, root)
    if q.suffix.lower() != ".pdf":
        raise RuntimeError("这一支只吃 .pdf（现在是 %s）" % q.suffix)

    import numpy as np
    import pdfplumber
    from docx import Document
    from docx.shared import Pt

    out_doc = Document()
    empty_pages = []
    with pdfplumber.open(str(q)) as pdf:
        picks = parse_pages(pages, len(pdf.pages), "pages")
        for idx, i in enumerate(picks):
            if idx:
                out_doc.add_page_break()
            lines = pdf.pages[i].extract_text_lines() or []
            if not lines:
                empty_pages.append(i + 1)
                out_doc.add_paragraph("（这一页没有文字层——扫描件请走「扫描件转 Word」）")
                continue

            left0 = min(x["x0"] for x in lines)
            right = max(x["x1"] for x in lines)
            tops = [x["top"] for x in lines]
            gaps = [b - a for a, b in zip(tops, tops[1:]) if b > a]
            # ⚠️「常规行距」取**下四分位**、不是中位数：段间空隙也会进 gaps，
            #    份数一多就把中位数抬上去 ⇒ 门限跟着变宽 ⇒ **所有行并成一段**
            #    （真机上拿一份「标题 + 两行正文 + 另起一段」的 PDF 试，全并成了一段 ✗）。
            #    段内行距才是占多数的那个，低分位抓的就是它。
            pitch = float(np.percentile(gaps, 25)) if gaps else 14.0
            lh = max(6.0, pitch * 0.8)

            groups = []
            for ln in lines:
                if groups:
                    prev = groups[-1][-1]
                    if (ln["x0"] > left0 + lh * 0.8                    # 缩进了
                            or prev["x1"] < right - pitch * 2.5        # 上一行明显短
                            or (ln["top"] - prev["top"]) > pitch * 1.5):
                        groups.append([ln])
                        continue
                    groups[-1].append(ln)
                else:
                    groups.append([ln])

            for grp in groups:
                text = ""
                for ln in grp:                                        # 西文之间补空格，中日韩不补
                    piece = ln["text"].strip()
                    if not piece:
                        continue
                    if text and not _is_cjk(text[-1]) and not _is_cjk(piece[0]):
                        text += " "
                    text += piece
                if not text:
                    continue
                sizes = [c["size"] for x in grp for c in (x.get("chars") or []) if c.get("size")]
                size = float(np.median(sizes)) if sizes else None
                para = out_doc.add_paragraph()
                run = para.add_run(text)
                run.font.size = Pt(max(6.0, min(36.0, size or 10.5)))

    if len(empty_pages) == len(picks):
        raise RuntimeError("这份 PDF 一页文字层都没有（是扫描件吧）——这种走「扫描件转 Word」，"
                           "那条会按版面重建")
    target = pathlib.Path(str(out)) if out else q.parent / ("%s.docx" % q.stem)
    dst = out_path(_avoid_clobber(target, [str(q)]), root)
    out_doc.save(str(dst))
    if empty_pages:
        print("pdf-to-docx: %d 页没有文字层（%s）" % (len(empty_pages), empty_pages), flush=True)
    return str(dst)


OPS = {
    "pdf-info": pdf_info,
    "pdf-split": pdf_split,
    "pdf-merge": pdf_merge,
    "pdf-transform": pdf_transform,
    "pdf-to-images": pdf_to_images,
    "pdf-to-pptx": pdf_to_pptx,
    "url-to-pdf": url_to_pdf,
    "pdf-extract-text": pdf_extract_text,
    "pdf-compress": pdf_compress,
    "pdf-encrypt": pdf_encrypt,
    "pdf-decrypt": pdf_decrypt,
    "images-to-pdf": images_to_pdf,
    "image-convert": image_convert,
    "image-resize": image_resize,
    "image-compress": image_compress,
    "image-grayscale": image_grayscale,
    "image-concat": image_concat,
    "image-grid": image_grid,
    "image-slice": image_slice,
    "image-grid-split": image_grid_split,
    "image-crop": image_crop,
    "image-trim": image_trim,
    "merge-workbook": merge_workbook,
    "merge-sheets": merge_sheets,
    "merge-lookup": merge_lookup,
    "split-sheet": split_sheet,
    "office-to-pdf": office_to_pdf,
    "office-to-images": office_to_images,
    "docx-merge": docx_merge,
    "docx-split-by-heading": docx_split_by_heading,
    "docx-split-by-page": docx_split_by_page,
    "docx-mailmerge": docx_mailmerge,
    "pptx-merge": pptx_merge,
    "pptx-split": pptx_split,
    "pptx-from-outline": pptx_from_outline,

    # ── 表格 → 文本 / 代码（导出） ──────────────────────────────────────────
    "xlsx-to-csv": _export_op("csv"),
    "xlsx-to-tsv": _export_op("tsv"),
    "xlsx-to-json": _export_op("json"),
    "xlsx-to-jsonl": _export_op("jsonl"),
    "xlsx-to-html": _export_op("html"),
    "xlsx-to-text": _export_op("text"),
    "xlsx-to-markdown": _export_op("markdown"),
    "xlsx-to-sql": _export_op("sql"),
    "xlsx-to-xml": _export_op("xml"),
    "xlsx-to-yaml": _export_op("yaml"),
    "xlsx-to-php": _export_op("php"),
    "xlsx-to-js": _export_op("js"),
    "xlsx-to-python": _export_op("python"),
    "xlsx-to-vcf": _export_op("vcf"),
    "xlsx-to-ics": _export_op("ics"),
    "xlsx-to-geojson": _export_op("geojson"),
    "xlsx-column-to-text": table_column_to_text,

    # ── 文本 / 代码 → 表格（导入） ──────────────────────────────────────────
    "csv-to-xlsx": _import_op("csv"),
    "tsv-to-xlsx": _import_op("tsv"),
    "json-to-xlsx": _import_op("json"),
    "text-to-xlsx": _import_op("text"),
    "textlist-to-xlsx": _import_op("textlist"),

    # ── 工作簿本身（工作表 / 图片 / 公式） ──────────────────────────────────
    "xlsx-info": xlsx_info,
    "xlsx-sheet-names": xlsx_sheet_names,
    "xlsx-extract-sheet": xlsx_extract_sheet,
    "xlsx-manage-sheets": xlsx_manage_sheets,
    "xlsx-add-sheets": xlsx_add_sheets,
    "xlsx-extract-images": xlsx_extract_images,
    "xlsx-formula-to-value": xlsx_formula_to_value,

    # ── 从单元格里捞东西 ────────────────────────────────────────────────────
    "xlsx-extract-phones": _extract_op("phone"),
    "xlsx-extract-emails": _extract_op("email"),
    "xlsx-extract-idcards": _extract_op("idcard"),
    "xlsx-extract-urls": _extract_op("url"),
    "xlsx-extract-ipv4": _extract_op("ipv4"),
    "xlsx-extract-hyperlinks": xlsx_extract_hyperlinks,

    # ── Excel 第二批：图表 / 透视 / 条件格式 / 版式打印 / 校验 / 编码 ───────
    "xlsx-chart": xlsx_chart,
    "xlsx-pivot": xlsx_pivot,
    "xlsx-conditional-format": xlsx_conditional_format,
    "xlsx-layout": xlsx_layout,
    "xlsx-number-format": xlsx_number_format,
    "xlsx-print-setup": xlsx_print_setup,
    "xlsx-header-footer": xlsx_header_footer,
    "xlsx-comments": xlsx_comments,
    "xlsx-add-hyperlinks": xlsx_add_hyperlinks,
    "xlsx-insert-image": xlsx_insert_image,
    "xlsx-validation": xlsx_validation,
    "xlsx-protect": xlsx_protect,
    "xlsx-unprotect": xlsx_unprotect,
    "text-encoding": text_encoding,
    "xlsx-id-card": xlsx_id_card,
    "xlsx-check-code": xlsx_check_code,
    "xlsx-filter-by-color": xlsx_filter_by_color,

    # ── 清洗 ────────────────────────────────────────────────────────────────
    "xlsx-type-convert": xlsx_type_convert,
    "xlsx-drop-empty": xlsx_drop_empty,
    "xlsx-dedupe": xlsx_dedupe,
    "xlsx-blank-duplicate-cells": xlsx_blank_duplicate_cells,
    "xlsx-sort-column": xlsx_sort_column,
    "xlsx-mask": xlsx_mask,
    "xlsx-split-column": xlsx_split_column,
    "xlsx-merge-columns": xlsx_merge_columns,
    "xlsx-wrap-column": xlsx_wrap_column,
    "xlsx-transpose": xlsx_transpose,
    "xlsx-find-replace": xlsx_find_replace,
    "xlsx-filter-rows": xlsx_filter_rows,
    "xlsx-clean-text": xlsx_clean_text,
    "xlsx-datetime-to-text": xlsx_datetime_to_text,
    "xlsx-reorder-columns": xlsx_reorder_columns,

    # ── 计算与统计 ──────────────────────────────────────────────────────────
    "xlsx-sum": xlsx_sum,
    "xlsx-group-by": xlsx_group_by,
    "xlsx-describe": xlsx_describe,

    # ── 多表对比 ────────────────────────────────────────────────────────────
    "xlsx-diff": xlsx_diff,
    "xlsx-multi-dedupe": xlsx_multi_dedupe,
    "xlsx-compare-files": xlsx_compare_files,

    # ── 随机 / 测试数据 ─────────────────────────────────────────────────────
    "xlsx-sample": xlsx_sample,
    "xlsx-shuffle": xlsx_shuffle,
    "xlsx-mock-data": xlsx_mock_data,
    "xlsx-create-files": xlsx_create_files,

    # ── PDF：组织 ───────────────────────────────────────────────────────────
    "pdf-to-txt": pdf_to_txt,
    "pdf-to-docx": pdf_to_docx,
    "pdf-extract-pages": pdf_extract_pages,
    "pdf-pages-per-sheet": pdf_pages_per_sheet,
    "pdf-halve-pages": pdf_halve_pages,
    "pdf-assemble": pdf_assemble,
    "pdf-bookmark": pdf_bookmark,
    "pdf-crop": pdf_crop,
    "pdf-resize-page": pdf_resize_page,
    "pdf-set-info": pdf_set_info,

    # ── PDF：编辑 / 优化 ────────────────────────────────────────────────────
    "pdf-watermark": pdf_watermark,
    "pdf-page-numbers": pdf_page_numbers,
    "pdf-overlay": pdf_overlay,
    "pdf-flatten": pdf_flatten,
    "pdf-rasterize": pdf_rasterize,
    "pdf-web-optimize": pdf_web_optimize,
    "pdf-repair": pdf_repair,
    "pdf-remove-metadata": pdf_remove_metadata,
    "pdf-extract-images": pdf_extract_images,

    # ── PDF：书签 / 去空页 / 去歪斜 / 增强 / 压体积 / 表单 / 表格 / 页眉页脚 ───
    "pdf-read-bookmarks": pdf_read_bookmarks,
    "pdf-split-by-bookmark": pdf_split_by_bookmark,
    "pdf-drop-blank-pages": pdf_drop_blank_pages,
    "pdf-deskew": pdf_deskew,
    "pdf-enhance": pdf_enhance,
    "pdf-compress-to-size": pdf_compress_to_size,
    "pdf-mask-area": pdf_mask_area,
    "pdf-fill-form": pdf_fill_form,
    "pdf-form-export": pdf_form_export,
    "pdf-form-import": pdf_form_import,
    "pdf-extract-tables": pdf_extract_tables,
    "pdf-header-footer": pdf_header_footer,
    "pdf-bates": pdf_bates,
    "pdf-extract-attachments": pdf_extract_attachments,
    "pdf-to-markdown": pdf_to_markdown,
    "pdf-extract-links": pdf_extract_links,
    "pdf-merge-keep-bookmarks": pdf_merge_keep_bookmarks,
    "pdf-annotate": pdf_annotate,

    # ── 图片：水印 / 证件照 / 压体积 / 调色 / 打码 / EXIF / GIF / base64 ───
    "image-watermark": image_watermark,
    "image-id-photo": image_id_photo,
    "image-compress-to-size": image_compress_to_size,
    "image-rotate": image_rotate,
    "image-adjust": image_adjust,
    "image-frame": image_frame,
    "image-mosaic": image_mosaic,
    "image-exif": image_exif,
    "image-info": image_info,
    "image-gif": image_gif,
    "image-encode": image_encode,
    "image-decode": image_decode,
    "image-to-ico": image_to_ico,
    "image-find-duplicates": image_find_duplicates,
    "image-number": image_number,

    # ── PPT：提取 / 批量改字 / 瘦身 / 版式 ─────────────────────────────────
    "pptx-extract-images": pptx_extract_images,
    "pptx-to-text": pptx_to_text,
    "pptx-to-markdown": pptx_to_markdown,
    "pptx-find-replace": pptx_find_replace,
    "pptx-set-font": pptx_set_font,
    "pptx-watermark": pptx_watermark,
    "pptx-page-numbers": pptx_page_numbers,
    "pptx-compress-images": pptx_compress_images,
    "pptx-resize": pptx_resize,
    "pptx-manage-slides": pptx_manage_slides,
    "pptx-extract-notes": pptx_extract_notes,
    "pptx-to-longimage": pptx_to_longimage,
    "pptx-comments": pptx_comments,
    "pptx-protect": pptx_protect,
    "pptx-unprotect": pptx_unprotect,

    # ── Word：查找替换 / 提取 / 格式 / 页眉页脚 / 水印 ─────────────────────
    "docx-find-replace": docx_find_replace,
    "docx-extract-images": docx_extract_images,
    "docx-to-text": docx_to_text,
    "docx-to-markdown": docx_to_markdown,
    "markdown-to-docx": markdown_to_docx,
    "docx-to-html": docx_to_html,
    "docx-extract-tables": docx_extract_tables,
    "docx-set-format": docx_set_format,
    "docx-fix-punctuation": docx_fix_punctuation,
    "docx-clean-text": docx_clean_text,
    "docx-strip-hyperlinks": docx_strip_hyperlinks,
    "docx-page-setup": docx_page_setup,
    "docx-header-footer": docx_header_footer,
    "docx-watermark": docx_watermark,
    "docx-set-props": docx_set_props,
    "docx-info": docx_info,
    "docx-compare": docx_compare,
    "docx-comments": docx_comments,
    "docx-protect": docx_protect,
    "docx-unprotect": docx_unprotect,
    "docx-swap-images": docx_swap_images,
    "docx-add-image": docx_add_image,

    # ── 文件元数据（一份入口管五种格式） ───────────────────────────────────
    "file-metadata": file_metadata,

    # ── 元数据第三批：ODF / EPUB / RTF / ZIP 注释 / MP3(ID3) ─────────────────
    "odf-metadata": odf_metadata,
    "epub-metadata": epub_metadata,
    "rtf-metadata": rtf_metadata,
    "zip-comment": zip_comment,
    "mp3-metadata": mp3_metadata,

    # ── 跨家族：打包 / 哈希 / 切分合并 / 纯文本 / 任意两文件对比 ────────────
    "pack-zip": pack_zip,
    "unpack-archive": unpack_archive,
    "file-hash": file_hash,
    "file-split": file_split,
    "file-join": file_join,
    "text-tools": text_tools,
    "file-compare": file_compare,
    "rename-files": rename_files,
    "scan-to-word": scan_to_word,
    "scan-to-excel": scan_to_excel,

    # ── 生成类（**没有输入文件**：产出落 out_dir） ──────────────────────────
    "qr-code": qr_code,
    "qr-decode": qr_decode,
    "gen-password": gen_password,
    "gen-mock-data": gen_mock_data,

    # ── OCR（走 Windows 自带识别引擎） ──────────────────────────────────────
    "image-ocr": image_ocr,
    "pdf-ocr": pdf_ocr,

    # ── PDF：查看 ───────────────────────────────────────────────────────────
    "pdf-search": pdf_search,
    "pdf-compare": pdf_compare,
    "pdf-set-viewer-prefs": pdf_set_viewer_prefs,
}

if __name__ == "__main__":  # 独立自测：python -m office_service.fileops <cmd> <json 参数>
    import json as _json
    import sys as _sys

    _cmd, _payload = _sys.argv[1], _json.loads(_sys.argv[2])
    _out = OPS[_cmd](**_payload)
    print(_json.dumps(_out, ensure_ascii=False, indent=1))
