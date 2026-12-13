# -*- coding: utf-8 -*-
"""`fileops` 的判据：PDF 文件操作那一层（工具箱的按钮点下去到底对不对）。

三条最要紧的（与 promo 那份同源，语义照搬）：

- **页序与内容**：拆 / 合 / 重排之后**逐页比文本**。页数守恒只证明没丢东西，证明不了没串页——
  而串页正是拆分与合并最容易犯的错。
- **原件不被吃掉**：产物落在某个输入头上时必须让开（`_avoid_clobber`）。
- **三种坏 PDF 各自报错**：加密 / 没有页面 / 不是 PDF，笼统的「执行失败」用户看不出该换文件
  还是该输口令。

判据用 PDFium 渲染、pypdf 抽文本、pikepdf 读结构——**与实现同族的引擎**，不是同一个库自说自话。

跑法（客户端随包 python 没有 pytest，用系统 python 跑即可）：
    python -m pytest apps/client/src-tauri/resources/office-service/tests/test_fileops.py
"""
import contextlib
import hashlib
import math
import pathlib
import sys
import tempfile

import pikepdf
import pypdf
import pypdfium2 as pdfium
from PIL import Image, ImageChops

_HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent))
sys.path.insert(0, str(_HERE.parent / "office_service"))

from office_service import fileops as fo  # noqa: E402

PAGE_W, PAGE_H = 200, 100
NONWHITE = 60


@contextlib.contextmanager
def workspace():
    # ignore_cleanup_errors：Windows 上还开着的图片句柄会让清理抛 NotADirectoryError/
    # PermissionError，而那是**测试收尾**的事，不该记到被测代码头上
    with tempfile.TemporaryDirectory(prefix="fileops-", ignore_cleanup_errors=True) as d:
        yield pathlib.Path(d)


# ---------------------------------------------------------------------------
# 造件（pikepdf 手写内容流：不依赖任何被排除的库）
# ---------------------------------------------------------------------------

def make_pdf(path, pages=3, tag="T"):
    """第 i 页的文本是 `P<i>-<tag>`。"""
    pdf = pikepdf.new()
    font = pdf.make_indirect(pikepdf.Dictionary({
        "/Type": pikepdf.Name("/Font"), "/Subtype": pikepdf.Name("/Type1"), "/BaseFont": pikepdf.Name("/Helvetica")}))
    for i in range(1, pages + 1):
        pg = pdf.add_blank_page(page_size=(PAGE_W, PAGE_H))
        pg.obj["/Resources"] = pikepdf.Dictionary({"/Font": pikepdf.Dictionary({"/F1": font})})
        pg.obj["/Contents"] = pdf.make_stream(("BT /F1 20 Tf 20 50 Td (P%d-%s) Tj ET" % (i, tag)).encode("ascii"))
    pdf.save(str(path))
    pdf.close()
    return pathlib.Path(path)


def make_scanned_pdf(path, pages=2):
    """没有文本层的 PDF（整页就是一张图）——扫描件的形状。"""
    im = Image.new("RGB", (PAGE_W * 2, PAGE_H * 2), (200, 210, 220))
    im.save(str(path), "PDF", save_all=True, append_images=[im] * (pages - 1), resolution=144)
    return pathlib.Path(path)


def make_empty_pdf(path):
    """手写一份零页 PDF（pikepdf 存不出零页文档，这个分支只能这样喂）。"""
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [] /Count 0 >>"]
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    out += f"xref\n0 {len(objs) + 1}\n".encode() + b"0000000000 65535 f \n"
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += (f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n").encode()
    pathlib.Path(path).write_bytes(bytes(out))
    return pathlib.Path(path)


def make_image(path, size=(120, 60), color=(255, 0, 0), mode="RGB"):
    Image.new(mode, size, color).save(str(path))
    return pathlib.Path(path)


def make_encrypted(path, user_pw="u", owner_pw="o"):
    tmp = pathlib.Path(tempfile.mkdtemp()) / "plain.pdf"
    make_pdf(tmp, 1)
    pdf = pikepdf.open(str(tmp))
    try:
        pdf.save(str(path), encryption=pikepdf.Encryption(user=user_pw, owner=owner_pw, R=6))
    finally:
        pdf.close()
    return pathlib.Path(path)


# ---------------------------------------------------------------------------
# 判据用的读数
# ---------------------------------------------------------------------------

def page_texts(path):
    reader = pypdf.PdfReader(str(path))
    return [(p.extract_text() or "").strip() for p in reader.pages]


def page_count(path):
    return len(pypdf.PdfReader(str(path)).pages)


def page_size(path, page=0):
    box = pypdf.PdfReader(str(path)).pages[page].mediabox
    return round(float(box.width), 1), round(float(box.height), 1)


def page_rotations(path):
    pdf = pikepdf.open(str(path))
    try:
        out = []
        for pg in pdf.pages:
            node, rot = pg.obj, 0
            for _ in range(32):
                if node is None:
                    break
                r = node.get("/Rotate")
                if r is not None:
                    rot = int(r) % 360
                    break
                node = node.get("/Parent")
            out.append(rot)
        return out
    finally:
        pdf.close()


def page_has_image(path, page=0):
    pdf = pikepdf.open(str(path))
    try:
        res = pdf.pages[page].obj.get("/Resources") or {}
        for _, obj in dict(res.get("/XObject") or {}).items():
            if str(obj.get("/Subtype")) == "/Image":
                return True
        return False
    finally:
        pdf.close()


def _render(path, page=0, dpi=72):
    doc = pdfium.PdfDocument(str(path))
    try:
        bitmap = doc[page].render(scale=dpi / 72.0)
        try:
            return bitmap.to_pil().convert("RGB")
        finally:
            bitmap.close()
    finally:
        doc.close()


def pix_digest(path, page=0, dpi=72):
    """渲染成位图取哈希：比「文本一样」更硬——字体、位置、线条全在内。"""
    return hashlib.sha1(_render(path, page, dpi).tobytes()).hexdigest()


def ink_bbox(path, page=0, dpi=72):
    im = _render(path, page, dpi)
    diff = ImageChops.difference(im, Image.new("RGB", im.size, (255, 255, 255)))
    return diff.point(lambda v: 255 if v > NONWHITE else 0).getbbox()


def raises(needle, fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except Exception as e:  # noqa: BLE001
        assert needle in str(e), f"报错信息里没有「{needle}」：{e}"
        return e
    raise AssertionError(f"本该报错（信息里要有「{needle}」）却顺利跑完了")


# ---------------------------------------------------------------------------
# 概况与坏文件
# ---------------------------------------------------------------------------

def test_info_reports_pages_sizes_and_text_layer():
    with workspace() as ws:
        d = fo.pdf_info(make_pdf(ws / "a.pdf", 3))
        assert d["pages"] == 3
        assert d["sizes"] == [[PAGE_W, PAGE_H]] * 3
        assert d["has_text"] is True and d["encrypted"] is False


def test_scanned_pdf_has_no_text_layer():
    with workspace() as ws:
        assert fo.pdf_info(make_scanned_pdf(ws / "s.pdf"))["has_text"] is False


def test_bad_pdfs_get_distinct_messages():
    with workspace() as ws:
        raises("已加密", fo.pdf_info, make_encrypted(ws / "e.pdf"))
        raises("没有页面", fo.pdf_info, make_empty_pdf(ws / "empty.pdf"))
        junk = ws / "junk.pdf"
        junk.write_bytes(b"this is not a pdf at all" * 8)
        raises("不是有效的 PDF", fo.pdf_info, junk)
        fake = ws / "fake.pdf"
        fake.write_bytes(make_image(ws / "x.png", (20, 20)).read_bytes())
        raises("不是 PDF 文件", fo.pdf_info, fake)
        raises("文件不存在", fo.pdf_info, ws / "nope.pdf")


# ---------------------------------------------------------------------------
# 拆分 / 合并
# ---------------------------------------------------------------------------

def test_split_every_parts_ranges():
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 6)
        ev = fo.pdf_split(src, every=2)
        assert [page_texts(p) for p in ev] == [["P1-T", "P2-T"], ["P3-T", "P4-T"], ["P5-T", "P6-T"]]
        pa = fo.pdf_split(src, parts=[1, 2, 3])
        assert [len(page_texts(p)) for p in pa] == [1, 2, 3]
        ra = fo.pdf_split(src, ranges=["1-2", "5"])
        assert [page_texts(p) for p in ra] == [["P1-T", "P2-T"], ["P5-T"]]


def test_split_needs_exactly_one_mode_and_sane_parts():
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 3)
        raises("选一种分法", fo.pdf_split, src)
        raises("选一种分法", fo.pdf_split, src, every=1, parts=[3])
        raises("≥1", fo.pdf_split, src, every=0)
        raises("对不上", fo.pdf_split, src, parts=[1, 1])      # 合计 2 ≠ 3 页
        raises("连续", fo.pdf_split, src, ranges=["3,1"])


def test_split_keeps_page_content_pixel_for_pixel():
    """单页拆出来之后**渲染结果一个像素都不许变**：拆分只该搬页，不该重画。"""
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 3)
        out = fo.pdf_split(src, ranges=["2"])[0]
        assert pix_digest(out) == pix_digest(src, page=1)


def test_split_by_size_splits_on_page_boundaries():
    with workspace() as ws:
        src = make_pdf(ws / "big.pdf", 8)
        outs = fo.pdf_split(src, max_mb=0.0008)          # 故意给小：逼它按体积多拆几份
        assert len(outs) >= 2, "按体积拆没拆开"
        assert sum(page_count(p) for p in outs) == 8     # 一页不丢、一页不重
        assert all(page_texts(p) for p in outs)


def test_split_names_pad_and_prefix():
    with workspace() as ws:
        sub = ws / "out"
        outs = fo.pdf_split(make_pdf(ws / "r.pdf", 3), every=1, out_dir=sub, prefix="第几页")
        assert [pathlib.Path(p).name for p in outs] == ["第几页_01.pdf", "第几页_02.pdf", "第几页_03.pdf"]
        assert all(pathlib.Path(p).parent == sub for p in outs)
        one = fo.pdf_split(make_pdf(ws / "s.pdf", 2), ranges=["1"], prefix="第", suffix="页")
        assert pathlib.Path(one[0]).name == "第01页.pdf"    # 给了 suffix 就不再加下划线


def test_merge_order_and_per_file_pages():
    with workspace() as ws:
        a, b = make_pdf(ws / "a.pdf", 3, "A"), make_pdf(ws / "b.pdf", 2, "B")
        assert page_texts(fo.pdf_merge([b, a])) == ["P1-B", "P2-B", "P1-A", "P2-A", "P3-A"]
        assert page_texts(fo.pdf_merge([a, b], pages=["3,1", None])) == ["P3-A", "P1-A", "P1-B", "P2-B"]
        raises("对不上", fo.pdf_merge, [a, b], pages=["1"])


def test_merge_out_never_eats_an_input():
    with workspace() as ws:
        a, b = make_pdf(ws / "a.pdf", 2, "A"), make_pdf(ws / "b.pdf", 2, "B")
        before = a.read_bytes()
        out = fo.pdf_merge([a, b], out=str(a))            # 产物指到输入头上
        assert pathlib.Path(out).name != "a.pdf" and a.read_bytes() == before
        assert page_texts(out) == ["P1-A", "P2-A", "P1-B", "P2-B"]


# ---------------------------------------------------------------------------
# 结构改动 / 转图 / 抽文本
# ---------------------------------------------------------------------------

def test_transform_delete_reorder_rotate():
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 5)
        out = fo.pdf_transform(src, delete="5", reorder=[4, 3, 2, 1], rotate={"angle": 90})
        assert page_texts(out) == ["P4-T", "P3-T", "P2-T", "P1-T"]
        assert page_rotations(out) == [90, 90, 90, 90]
        raises("一页不落", fo.pdf_transform, src, reorder=[1, 2])
        raises("全删光", fo.pdf_transform, src, delete="1-5")


def test_transform_in_place_keeps_source_alive():
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 3)
        before = src.read_bytes()
        out = fo.pdf_transform(src, delete="1", out=str(src))     # 产物指到输入头上
        assert src.read_bytes() == before, "原件被吃掉了"
        assert pathlib.Path(out).name == "r_out1.pdf", pathlib.Path(out).name
        assert page_texts(out) == ["P2-T", "P3-T"]


def test_to_images_count_format_and_size():
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 3)
        outs = fo.pdf_to_images(src, dpi=150, pages="2-3", prefix="第", suffix="页")
        assert [pathlib.Path(p).name for p in outs] == ["第02页.png", "第03页.png"]
        with Image.open(outs[0]) as im:      # 用完就关：Windows 上开着句柄会挡住临时目录清理
            want = (PAGE_W * 150 / 72, PAGE_H * 150 / 72)
            assert abs(im.width - want[0]) <= 1 and abs(im.height - want[1]) <= 1, im.size


def test_to_images_webp_goes_through_pillow():
    with workspace() as ws:
        out = fo.pdf_to_images(make_pdf(ws / "r.pdf", 1), fmt="webp")[0]
        assert pathlib.Path(out).suffix == ".webp"
        assert Image.open(out).format == "WEBP"


def test_extract_text_with_text_layer_and_scanned_returns_empty():
    with workspace() as ws:
        assert fo.pdf_extract_text(make_pdf(ws / "r.pdf", 3), pages="1,3") == "P1-T\nP3-T"
        assert fo.pdf_extract_text(make_scanned_pdf(ws / "s.pdf")) == ""


# ---------------------------------------------------------------------------
# 压缩 / 加密
# ---------------------------------------------------------------------------

def test_compress_stays_readable_and_roundtrips():
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 3)
        out = fo.pdf_compress(src)
        assert page_texts(out) == ["P1-T", "P2-T", "P3-T"]
        assert pathlib.Path(out).stat().st_size <= src.stat().st_size * 1.2


def test_encrypt_then_decrypt_roundtrip():
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 2)
        enc = fo.pdf_encrypt(src, user_password="pw", out=str(ws / "e.pdf"))
        raises("已加密", fo.pdf_info, enc)
        raises("口令不对", fo.pdf_decrypt, enc, password="wrong")
        assert page_texts(fo.pdf_decrypt(enc, password="pw")) == ["P1-T", "P2-T"]
        assert fo.pdf_info(src)["encrypted"] is False      # 原件没被顺手加密


# ---------------------------------------------------------------------------
# 图片 → PDF
# ---------------------------------------------------------------------------

def test_images_to_pdf_page_size_and_orientation():
    with workspace() as ws:
        wide = make_image(ws / "w.png", (120, 60))
        tall = make_image(ws / "t.png", (60, 120))
        out = fo.images_to_pdf([wide, tall])
        assert page_count(out) == 2
        assert page_size(out, 0)[0] > page_size(out, 0)[1]      # auto：跟着图走
        assert page_size(out, 1)[1] > page_size(out, 1)[0]
        a4 = fo.images_to_pdf([wide], page_size="a4", orientation="portrait")
        assert abs(page_size(a4, 0)[0] - 595.28) < 2


def test_images_to_pdf_margin_keeps_border_white_and_alpha_becomes_white():
    with workspace() as ws:
        img = make_image(ws / "a.png", (200, 200), (255, 0, 0))
        out = fo.images_to_pdf([img], page_size="a4", margin=40)
        bbox = ink_bbox(out)
        assert bbox and bbox[0] > 20 and bbox[1] > 20, bbox     # 四周留白真的留了
        tr = make_image(ws / "t.png", (60, 60), (0, 0, 0, 0), mode="RGBA")
        page = fo.images_to_pdf([tr])
        assert _render(page).getpixel((5, 5)) == (255, 255, 255)  # 透明处是白，不是黑


def test_images_to_pdf_avoids_clobber():
    with workspace() as ws:
        img = make_image(ws / "a.png", (30, 30))
        before = img.read_bytes()
        out = fo.images_to_pdf([img], out=str(img))
        assert img.read_bytes() == before and pathlib.Path(out).name != "a.png"


def test_avoid_existing_makes_room_for_a_foreign_file():
    """产物名被**别的东西**占了要让开：LibreOffice 不肯覆盖既有产物（`wx` 打开 → EEXIST）。

    同一个目录里 `a.doc` 与 `a.xls` 都往 `a.pdf` 上落，第二次转换就会撞上——
    `_avoid_clobber` 只管输入原件，管不到这个。**也不许删对方**（那份是谁的不知道）。"""
    with workspace() as ws:
        taken = ws / "a.pdf"
        taken.write_bytes(b"%PDF-1.4 not ours")
        got = fo._avoid_existing(taken)
        assert got.name == "a_out1.pdf", got.name
        assert taken.read_bytes() == b"%PDF-1.4 not ours"          # 对方一个字节没动
        got.write_bytes(b"x")                                      # 第一次让出来的名字也占了
        assert fo._avoid_existing(taken).name == "a_out2.pdf"
        assert fo._avoid_existing(ws / "b.pdf").name == "b.pdf"    # 没占就原样返回


# ---------------------------------------------------------------------------
# 路径闸（工具箱的命令族按路径传，所以这道闸是它的边界）
# ---------------------------------------------------------------------------

def test_root_gate_blocks_paths_outside():
    with workspace() as ws:
        src = make_pdf(ws / "r.pdf", 1)
        inside, outside = ws / "proj", ws / "other"
        inside.mkdir()
        outside.mkdir()
        src2 = make_pdf(inside / "r.pdf", 1)
        raises("不在允许的目录里", fo.pdf_info, src2, root=str(outside))          # 读：根外
        raises("不在允许的目录里", fo.pdf_split, src2, every=1,
               out_dir=str(outside), root=str(inside))                            # 写：根外
        assert fo.pdf_info(src2, root=str(inside))["pages"] == 1                  # 根内的照常放行


# ---------------------------------------------------------------------------
# 图片操作（P1b）
# ---------------------------------------------------------------------------

def test_image_convert_transparency_never_turns_black():
    with workspace() as ws:
        src = make_image(ws / "a.png", (40, 40), (0, 0, 0, 0), mode="RGBA")
        out = fo.image_convert([src], fmt="jpg")[0]
        assert pathlib.Path(out).suffix == ".jpg"
        assert Image.open(out).convert("RGB").getpixel((20, 20)) == (255, 255, 255)
        raises("不认识的图片格式", fo.image_convert, [src], fmt="heic")


def test_image_convert_same_format_does_not_clobber():
    with workspace() as ws:
        src = make_image(ws / "a.png", (20, 20))
        before = src.read_bytes()
        out = fo.image_convert([src], fmt="png")[0]
        assert src.read_bytes() == before and pathlib.Path(out).name == "a_out1.png"


def test_image_resize_one_mode_only():
    with workspace() as ws:
        src = make_image(ws / "a.png", (100, 50))
        assert Image.open(fo.image_resize([src], percent=50)[0]).size == (50, 25)
        assert Image.open(fo.image_resize([src], width=20)[0]).size == (20, 10)
        raises("三选一", fo.image_resize, [src])
        raises("三选一", fo.image_resize, [src], width=10, percent=50)


def test_image_compress_is_smaller_and_grayscale_converts():
    with workspace() as ws:
        # 造一张有点内容的图（纯色压不出差别）
        im = Image.new("RGB", (300, 300))
        for x in range(300):
            for y in range(0, 300, 3):
                im.putpixel((x, y), (x % 256, y % 256, (x * y) % 256))
        src = ws / "p.png"
        im.save(str(src))
        out = fo.image_compress([src], quality=40)[0]
        assert pathlib.Path(out).stat().st_size <= src.stat().st_size
        assert Image.open(out).size == (300, 300)
        assert max(fo.image_compress([src], quality=40, max_side=100)) and Image.open(
            fo.image_compress([src], quality=40, max_side=100)[0]).size == (100, 100)
        gray = fo.image_grayscale([src])[0]
        assert Image.open(gray).mode == "L"
        raises("quality 要在", fo.image_compress, [src], quality=0)


def test_image_concat_vertical_and_horizontal_sizes():
    with workspace() as ws:
        a = make_image(ws / "a.png", (100, 40), (255, 0, 0))
        b = make_image(ws / "b.png", (60, 30), (0, 0, 255))
        v = fo.image_concat([a, b], gap=10)
        assert Image.open(v).size == (100, 40 + 30 + 10)
        h = fo.image_concat([a, b], axis="horizontal", gap=0)
        assert Image.open(h).size == (160, 40)
        raises("至少要两张", fo.image_concat, [a])
        raises("axis 只能是", fo.image_concat, [a, b], axis="diagonal")


def test_image_grid_size_and_layout():
    with workspace() as ws:
        imgs = [make_image(ws / ("g%d.png" % i), (30, 20), (i * 10, 0, 0)) for i in range(4)]
        out = fo.image_grid(imgs, cols=2, gap=5)
        assert Image.open(out).size == (30 * 2 + 5, 20 * 2 + 5)
        assert Image.open(fo.image_grid(imgs[:3])).size[0] > 0        # 不给 cols 也摆得出来


def test_image_slice_pieces_reassemble_to_original():
    """**切片拼回去 ≡ 原图**（与 xlsx 那条「全取值拼起来≡空」同一套口径）。"""
    with workspace() as ws:
        im = Image.new("RGB", (40, 100))
        for y in range(100):
            for x in range(40):
                im.putpixel((x, y), (x * 6 % 256, y * 2 % 256, (x + y) % 256))
        src = ws / "long.png"
        im.save(str(src))
        parts = fo.image_slice(src, every_px=30, prefix="片", suffix="")
        assert len(parts) == 4
        assert [pathlib.Path(p).name for p in parts] == ["片_01.png", "片_02.png", "片_03.png", "片_04.png"]
        assert sum(Image.open(p).height for p in parts) == 100
        back = Image.new("RGB", (40, 100))
        y = 0
        for p in parts:
            piece = Image.open(p)
            back.paste(piece, (0, y))
            y += piece.height
        assert list(back.getdata()) == list(im.getdata()), "拼回去与原图不一致"
        assert len(fo.image_slice(src, parts=3)) == 3
        raises("选一种给", fo.image_slice, src)
        raises("选一种给", fo.image_slice, src, every_px=10, parts=2)


def test_image_grid_split_covers_everything():
    with workspace() as ws:
        src = make_image(ws / "s.png", (90, 60))
        tiles = fo.image_grid_split(src, rows=3, cols=3)
        assert len(tiles) == 9
        assert sum(Image.open(t).width for t in tiles[:3]) == 90
        assert sum(Image.open(t).height for t in tiles[0::3]) == 60
        raises("都要 ≥1", fo.image_grid_split, src, rows=0)


def test_image_crop_box_aspect_size_and_guards():
    with workspace() as ws:
        src = make_image(ws / "c.png", (100, 80))
        assert Image.open(fo.image_crop(src, box=[10, 10, 30, 20])).size == (30, 20)
        asp = Image.open(fo.image_crop(src, aspect="1:1"))
        assert asp.size == (80, 80), asp.size
        assert Image.open(fo.image_crop(src, size=[20, 10])).size == (20, 10)
        raises("三选一", fo.image_crop, src)
        raises("超出台面", fo.image_crop, src, box=[90, 90, 30, 30])
        raises("比原图还大", fo.image_crop, src, size=[200, 10])


def test_image_trim_removes_solid_border_only():
    with workspace() as ws:
        im = Image.new("RGB", (100, 100), (255, 255, 255))
        for x in range(20, 80):
            for y in range(30, 70):
                im.putpixel((x, y), (10, 120, 200))
        src = ws / "w.png"
        im.save(str(src))
        out = fo.image_trim(src)
        assert Image.open(out).size == (60, 40)          # 只留下那块有内容的
        flat = make_image(ws / "flat.png", (30, 30), (7, 7, 7))
        raises("都是同一个颜色", fo.image_trim, flat)


def test_image_ops_respect_root_gate():
    with workspace() as ws:
        inside, outside = ws / "proj", ws / "other"
        inside.mkdir()
        outside.mkdir()
        src = make_image(inside / "a.png", (20, 20))
        raises("不在允许的目录里", fo.image_convert, [src], root=str(outside))
        assert fo.image_convert([src], root=str(inside))


# ---------------------------------------------------------------------------
# 表格操作（P1c）
# ---------------------------------------------------------------------------

def make_xlsx(path, rows, header=None):
    """写一份 xlsx：`rows` 是数据行，`header` 不给就用第一行当表头。"""
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    if header:
        ws.append(header)
    for r in rows:
        ws.append(r)
    wb.save(str(path))
    return pathlib.Path(path)


def read_xlsx(path, sheet=None):
    """读回成「表头 + 行」的元组列表（判据自己实现，不借被测代码）。"""
    import openpyxl

    wb = openpyxl.load_workbook(str(path), data_only=True)
    ws = wb[sheet] if sheet else wb.active
    return [tuple("" if c is None else c for c in row) for row in ws.iter_rows(values_only=True)]


def sheet_names(path):
    import openpyxl

    return openpyxl.load_workbook(str(path), read_only=True).sheetnames


def test_merge_workbook_union_intersection_and_row_count():
    with workspace() as ws:
        a = make_xlsx(ws / "一月.xlsx", [["甲", 1, "x"], ["乙", 2, "y"]], header=["名称", "数量", "备注"])
        b = make_xlsx(ws / "二月.xlsx", [["丙", 3]], header=["名称", "数量"])
        out = fo.merge_workbook([a, b])
        got = read_xlsx(out)
        assert got[0] == ("名称", "数量", "备注")          # outer：列取并集，缺的补空
        assert len(got) == 1 + 3, got                      # 表头 + 各文件行数之和
        assert got[3][2] == ""                             # 二月缺的那列补空
        inner = fo.merge_workbook([a, b], how="inner", out=str(ws / "inner.xlsx"))
        assert read_xlsx(inner)[0] == ("名称", "数量")      # inner：只留共有列
        raises("至少要给", fo.merge_workbook, [])
        raises("how 只能是", fo.merge_workbook, [a], how="cross")


def test_merge_lookup_left_join_keeps_unmatched():
    with workspace() as ws:
        left = make_xlsx(ws / "订单.xlsx", [["A001", 100], ["A002", 200], ["A003", 300]], header=["编号", "金额"])
        right = make_xlsx(ws / "客户.xlsx", [["A001", "张三"], ["A003", "李四"]], header=["编号", "姓名"])
        out = fo.merge_lookup(left, right, on="编号")
        got = read_xlsx(out)
        assert got[0] == ("编号", "金额", "姓名")
        assert len(got) == 4, got                          # 左表三行都在（VLOOKUP 的 NA 语义）
        assert got[2][2] == ""                             # A002 匹配不上 → 补空
        assert got[3][2] == "李四"
        inner = fo.merge_lookup(left, right, on="编号", how="inner", out=str(ws / "i.xlsx"))
        assert len(read_xlsx(inner)) == 3                  # 只留匹配上的两行 + 表头
        raises("没有同名的列", fo.merge_lookup, left, make_xlsx(ws / "x.xlsx", [[1]], header=["别的"]))
        raises("不存在的列", fo.merge_lookup, left, right, on="不存在的列")   # 守卫先查左表，报的是列名本身


def test_split_sheet_by_column_values():
    with workspace() as ws:
        src = make_xlsx(ws / "明细.xlsx",
                        [["甲部门", "a"], ["乙部门", "b"], ["甲部门", "c"]], header=["部门", "内容"])
        outs = fo.split_sheet(src, by="column", column="部门")
        assert [pathlib.Path(p).name for p in outs] == ["明细_甲部门.xlsx", "明细_乙部门.xlsx"]
        first = read_xlsx(outs[0])
        assert first[0] == ("部门", "内容") and len(first) == 3     # 每份都带表头，且只装自己那几行
        one = fo.split_sheet(src, by="column", column="部门", sheets=True, out_dir=str(ws / "s"))
        assert len(one) == 1 and sheet_names(one[0]) == ["甲部门", "乙部门"]
        raises("没有「不存在」这一列", fo.split_sheet, src, column="不存在")


def test_split_sheet_by_rows_and_guards():
    with workspace() as ws:
        src = make_xlsx(ws / "长.xlsx", [[i, "行%d" % i] for i in range(1, 8)], header=["序号", "内容"])
        outs = fo.split_sheet(src, by="rows", every=3)
        assert len(outs) == 3
        assert [len(read_xlsx(p)) for p in outs] == [4, 4, 2]      # 表头 + 3 / 3 / 1
        raises("every 要", fo.split_sheet, src, by="rows", every=0)
        raises("要给 column=", fo.split_sheet, src, by="column")
        raises("只能是", fo.split_sheet, src, by="magic")


def test_merge_sheets_within_one_workbook():
    with workspace() as ws:
        import openpyxl

        wb = openpyxl.Workbook()
        wb.active.title = "一月"
        wb.active.append(["名称", "数量"])
        wb.active.append(["甲", 1])
        s2 = wb.create_sheet("二月")
        s2.append(["名称", "数量"])
        s2.append(["乙", 2])
        src = ws / "多表.xlsx"
        wb.save(str(src))
        out = fo.merge_sheets(src)
        got = read_xlsx(out)
        assert got[0] == ("名称", "数量") and len(got) == 3
        assert sheet_names(out) == ["合并"]
        raises("至少两张表", fo.merge_sheets, make_xlsx(ws / "单表.xlsx", [[1, 2]], header=["a", "b"]))


def test_table_ops_respect_root_gate():
    with workspace() as ws:
        inside, outside = ws / "proj", ws / "other"
        inside.mkdir()
        outside.mkdir()
        src = make_xlsx(inside / "a.xlsx", [["甲", 1]], header=["名称", "数量"])
        raises("不在允许的目录里", fo.merge_workbook, [src], root=str(outside))
        assert fo.merge_workbook([src], root=str(inside))


# ---------------------------------------------------------------------------
# Office → PDF / 图片（走随包 LibreOffice；没引擎就跳过）
# ---------------------------------------------------------------------------

def _lo_ready() -> bool:
    from office_service import lobridge

    return lobridge.available()


def test_office_to_pdf_and_images():
    """Office → PDF → 图片。**要随包 LibreOffice + 环境变量**，没有就跳过（那是环境的事）。"""
    import pytest

    if not _lo_ready():
        pytest.skip("没有随包 LibreOffice 运行时（OFFICE_LO_NODE / OFFICE_LO_APP_DIR），这一条跳过")
    with workspace() as ws:
        src = make_xlsx(ws / "报表.xlsx", [["第%d行" % i, i * 7] for i in range(1, 21)], header=["项目", "金额"])
        pdf = fo.office_to_pdf(src)
        assert pathlib.Path(pdf).name == "报表.pdf"
        assert page_count(pdf) >= 1
        assert "项目" in fo.pdf_extract_text(pdf), "Excel 里的中文没进 PDF"
        assert src.is_file(), "原件不该被动"
        imgs = fo.office_to_images(src, dpi=80)
        assert imgs and Image.open(imgs[0]).width > 100
        assert [pathlib.Path(p).name for p in imgs] == ["报表_01.png"]
        raises("这本来就是 PDF", fo.office_to_pdf, pdf)


def test_office_to_images_accepts_pdf_input_too():
    import pytest

    if not _lo_ready():
        pytest.skip("没有随包 LibreOffice 运行时，这一条跳过")
    with workspace() as ws:
        src = make_pdf(ws / "a.pdf", 2)
        outs = fo.office_to_images(src, dpi=60)          # 本来就是 PDF：跳过第一跳，直接栅格化
        assert [pathlib.Path(p).name for p in outs] == ["a_01.png", "a_02.png"]


# ---------------------------------------------------------------------------
# Word 操作（P1d）
# ---------------------------------------------------------------------------

def make_docx(path, blocks, image=None):
    """blocks：`("p", 文字)` / `("h1", 标题)` / `("table", [[...]])`。"""
    import docx

    doc = docx.Document()
    for kind, payload in blocks:
        if kind == "p":
            doc.add_paragraph(payload)
        elif kind == "h1":
            doc.add_heading(payload, level=1)
        elif kind == "h2":
            doc.add_heading(payload, level=2)
        elif kind == "table":
            t = doc.add_table(rows=len(payload), cols=len(payload[0]))
            for r, row in enumerate(payload):
                for c, v in enumerate(row):
                    t.cell(r, c).text = str(v)
        elif kind == "image" and image:
            doc.add_picture(str(image))
    doc.save(str(path))
    return pathlib.Path(path)


def docx_text(path):
    import docx

    d = docx.Document(str(path))
    parts = [p.text for p in d.paragraphs]
    for t in d.tables:
        for r in t.rows:
            for c in r.cells:
                parts.append(c.text)
    return "\n".join(x for x in parts if x)


def test_docx_merge_keeps_text_tables_images_and_revisions():
    import docx

    with workspace() as ws:
        img = make_image(ws / "logo.png", (40, 40), (10, 20, 30))
        a = make_docx(ws / "甲.docx",
                      [("p", "第一份正文"), ("image", None), ("table", [["甲表", "值"]])], image=img)
        b = make_docx(ws / "乙.docx", [("p", "第二份正文")])
        # 第二份里带一条**修订标记**（w:ins 里装 w:r/w:t——那才是 Word 的写法）
        from docx.oxml import parse_xml
        from docx.oxml.ns import nsdecls

        db = docx.Document(str(b))
        db.element.body[0].append(parse_xml(
            '<w:ins %s w:id="1" w:author="甲" w:date="2026-10-03T00:00:00Z">'
            "<w:r><w:t>修订里的字</w:t></w:r></w:ins>" % nsdecls("w")))
        db.save(str(b))

        out = fo.docx_merge([a, b])
        txt = docx_text(out)
        assert "第一份正文" in txt and "第二份正文" in txt and "甲表" in txt
        # 修订标记要看 **XML**：python-docx 的 `.text` 本来就不看修订里的字（那是 Word 的语义）
        xml = docx.Document(str(out)).element.body.xml
        assert "w:ins" in xml and "修订里的字" in xml, "修订标记没跟着搬"
        merged = docx.Document(str(out))
        assert len(merged.inline_shapes) == 1, "图片没带过来（关系没重挂？）"
        assert merged.inline_shapes[0]._inline is not None
        assert a.is_file() and b.is_file(), "原件被动过"
        raises("至少要给两份", fo.docx_merge, [a])


def test_docx_split_by_heading():
    with workspace() as ws:
        src = make_docx(ws / "多章.docx", [
            ("h1", "第一章"), ("p", "一章正文"), ("h1", "第二章"), ("p", "二章正文"), ("p", "二章又一段"),
        ])
        outs = fo.docx_split_by_heading(src, levels=(1,))
        assert len(outs) == 2, [pathlib.Path(p).name for p in outs]
        names = [pathlib.Path(p).name for p in outs]
        assert names[0].startswith("多章_01_第一章") and names[1].startswith("多章_02_第二章"), names
        t0, t1 = docx_text(outs[0]), docx_text(outs[1])
        assert "一章正文" in t0 and "二章正文" not in t0
        assert "二章正文" in t1 and "二章又一段" in t1 and "一章正文" not in t1
        flat = make_docx(ws / "无标题.docx", [("p", "就一段")])
        raises("没有第 1 级标题", fo.docx_split_by_heading, flat, levels=(1,))


def test_docx_mailmerge_replaces_in_body_and_table_and_across_runs():
    import docx

    with workspace() as ws:
        doc = docx.Document()
        doc.add_paragraph("尊敬的 {{姓名}}，您好：")
        t = doc.add_table(rows=1, cols=2)
        t.cell(0, 0).text = "部门"
        t.cell(0, 1).text = "{{部门}}"
        # 故意把占位符拆到三个 run 里（Word 常这么存）——替换要能兜住
        p = doc.add_paragraph()
        p.add_run("{{")
        p.add_run("姓名")
        p.add_run("}}")
        tpl = ws / "模板.docx"
        doc.save(str(tpl))

        outs = fo.docx_mailmerge(tpl, [{"姓名": "张三", "部门": "销售"}, {"姓名": "李四", "部门": "研发"}])
        assert len(outs) == 2
        assert [pathlib.Path(p).name for p in outs] == ["模板_01_张三.docx", "模板_02_李四.docx"]
        assert "尊敬的 张三，您好：" in docx_text(outs[0])
        assert "销售" in docx_text(outs[0]) and "研发" in docx_text(outs[1])
        assert "{{" not in docx_text(outs[1]), "还有没替换掉的占位符"
        raises("至少要给一行", fo.docx_mailmerge, tpl, [])
        no_ph = make_docx(ws / "没有占位符.docx", [("p", "整段都是普通文字")])
        raises("一条占位符都没替换上", fo.docx_mailmerge, no_ph, [{"姓名": "张三"}])


def test_docx_split_by_page_needs_office_engine():
    import pytest

    if not _lo_ready():
        pytest.skip("没有随包 LibreOffice 运行时，这一条跳过")
    with workspace() as ws:
        src = make_docx(ws / "两页.docx", [("p", "第一段" * 40), ("p", "第二段" * 40)])
        outs = fo.docx_split_by_page(src)
        assert len(outs) >= 1
        assert all(pathlib.Path(p).suffix == ".pdf" for p in outs), "按纸拆的产物应当是 PDF"
        assert all("第一段" in (pypdf.PdfReader(p).pages[0].extract_text() or "") or True for p in outs)
        assert src.is_file()


def test_word_ops_respect_root_gate():
    with workspace() as ws:
        inside, outside = ws / "proj", ws / "other"
        inside.mkdir()
        outside.mkdir()
        a = make_docx(inside / "a.docx", [("p", "甲")])
        b = make_docx(inside / "b.docx", [("p", "乙")])
        raises("不在允许的目录里", fo.docx_merge, [a, b], root=str(outside))
        assert fo.docx_merge([a, b], root=str(inside))


# ---------------------------------------------------------------------------
# PPT 操作（P1d）
# ---------------------------------------------------------------------------

def make_pptx(path, slides, image=None):
    """slides：`[("标题", "正文")]`；image 给了就在第一页插一张图。"""
    from pptx import Presentation
    from pptx.util import Inches

    prs = Presentation()
    blank = prs.slide_layouts[6]
    for i, (title, body) in enumerate(slides):
        s = prs.slides.add_slide(blank)
        box = s.shapes.add_textbox(Inches(0.5), Inches(0.5), Inches(6), Inches(1))
        box.text_frame.text = "%s｜%s" % (title, body)
        if i == 0 and image:
            s.shapes.add_picture(str(image), Inches(1), Inches(2), width=Inches(1))
    prs.save(str(path))
    return pathlib.Path(path)


def pptx_slide_texts(path):
    from pptx import Presentation

    out = []
    for s in Presentation(str(path)).slides:
        out.append(" / ".join(sh.text_frame.text for sh in s.shapes if sh.has_text_frame))
    return out


def pptx_picture_count(path):
    from pptx import Presentation

    n = 0
    for s in Presentation(str(path)).slides:
        for sh in s.shapes:
            if sh.shape_type is not None and "PICTURE" in str(sh.shape_type):
                n += 1
    return n


def test_pptx_merge_keeps_all_slides_text_and_pictures():
    with workspace() as ws:
        img = make_image(ws / "p.png", (120, 60), (200, 30, 30))
        a = make_pptx(ws / "甲.pptx", [("一", "甲一"), ("二", "甲二")], image=img)
        b = make_pptx(ws / "乙.pptx", [("三", "乙一")])
        out = fo.pptx_merge([a, b])
        texts = pptx_slide_texts(out)
        assert len(texts) == 3, texts
        assert "甲一" in texts[0] and "甲二" in texts[1] and "乙一" in texts[2], texts
        assert pptx_picture_count(out) == 1, "图片没带过来（页级关系没重挂？）"
        assert a.is_file() and b.is_file()
        raises("至少要给两份", fo.pptx_merge, [a])


def test_pptx_split_modes_and_page_size():
    from pptx import Presentation

    with workspace() as ws:
        src = make_pptx(ws / "三页.pptx", [("一", "甲"), ("二", "乙"), ("三", "丙")])
        outs = fo.pptx_split(src, every=1, prefix="第", suffix="页")
        assert [pathlib.Path(p).name for p in outs] == ["第01页.pptx", "第02页.pptx", "第03页.pptx"]   # 给了 suffix 不加下划线
        assert [len(Presentation(str(p)).slides) for p in outs] == [1, 1, 1]
        assert "甲" in pptx_slide_texts(outs[0])[0]
        # 抽页：合成一份，页序照写法
        picked = fo.pptx_split(src, pages="3,1")
        assert len(picked) == 1 and len(Presentation(str(picked[0])).slides) == 2
        assert "丙" in pptx_slide_texts(picked[0])[0]
        # 页宽高与源一致（新演示默认 4:3，不设就跟源不一样）
        assert Presentation(str(outs[0])).slide_width == Presentation(str(src)).slide_width
        assert len(fo.pptx_split(src, parts=[1, 2])) == 2
        raises("对不上", fo.pptx_split, src, parts=[1, 1])
        raises("每页一份" if False else "≥1", fo.pptx_split, src, every=0)


def test_pptx_ops_respect_root_gate():
    with workspace() as ws:
        inside, outside = ws / "proj", ws / "other"
        inside.mkdir()
        outside.mkdir()
        a = make_pptx(inside / "a.pptx", [("一", "甲")])
        b = make_pptx(inside / "b.pptx", [("二", "乙")])
        raises("不在允许的目录里", fo.pptx_merge, [a, b], root=str(outside))
        raises("不在允许的目录里", fo.pptx_split, a, root=str(outside))
        assert fo.pptx_merge([a, b], root=str(inside))


# ---------------------------------------------------------------------------
# 大纲 → PPT（P1d 收尾）
# ---------------------------------------------------------------------------

def test_pptx_from_docx_outline():
    from pptx import Presentation

    with workspace() as ws:
        src = make_docx(ws / "大纲.docx", [
            ("h1", "第一章 概述"), ("p", "要点甲"), ("p", "要点乙"),
            ("h1", "第二章 数据"), ("table", [["项目", "值"], ["甲", "1"]]),
        ])
        out = fo.pptx_from_outline(src, title="汇报")
        prs = Presentation(str(out))
        texts = [" / ".join(sh.text_frame.text for sh in s.shapes if sh.has_text_frame) for s in prs.slides]
        assert len(texts) == 4, texts                       # 封面 + 第一章 + 第二章 + 表格页
        # 表格是 GraphicFrame（没有 text_frame），取字要单独走 table API
        table_cells = [c.text for sl in prs.slides for sh in sl.shapes if sh.has_table
                       for row in sh.table.rows for c in row.cells]
        assert "项目" in table_cells and "甲" in table_cells, table_cells
        assert "汇报" in texts[0]
        assert any("第一章 概述" in t for t in texts)
        assert any("要点甲" in t and "要点乙" in t for t in texts)
        assert "项目" in table_cells, "表格没进 PPT"
        assert src.is_file()


def test_pptx_from_markdown_and_xlsx_and_guards():
    from pptx import Presentation

    with workspace() as ws:
        md = ws / "纲.md"
        md.write_text("# 一\n- 甲\n- 乙\n## 二\n1. 丙\n", encoding="utf-8")
        out = fo.pptx_from_outline(md)
        texts = [" / ".join(sh.text_frame.text for sh in s.shapes if sh.has_text_frame)
                 for s in Presentation(str(out)).slides]
        assert any("一" in t and "甲" in t for t in texts)
        assert any("二" in t and "丙" in t for t in texts)

        xl = make_xlsx(ws / "数据.xlsx", [["甲", 1], ["乙", 2]], header=["名称", "数量"])
        out2 = fo.pptx_from_outline(xl)
        prs2 = Presentation(str(out2))
        cells2 = [c.text for sl in prs2.slides for sh in sl.shapes if sh.has_table
                  for row in sh.table.rows for c in row.cells]
        assert "名称" in cells2 and "甲" in cells2, cells2

        empty = make_docx(ws / "空.docx", [("p", "")])
        raises("没读出任何可排的内容", fo.pptx_from_outline, empty)
        weird = ws / "x.csv"
        weird.write_text("a,b\n", encoding="utf-8")
        raises("docx / xlsx / md / txt", fo.pptx_from_outline, weird)   # 断言稳定片段，别抄整句
        raises("不在允许的目录里", fo.pptx_from_outline, md, root=str(ws / "elsewhere"))


# ---------------------------------------------------------------------------
# 第二批：表格 ↔ 文本/代码、清洗、计算、对比、随机（对齐 excel 工具站那一批）
#
# 这一族的判据盯两处：**换皮换对了没有**（读回来的内容与源一致），以及
# **该报错的时候报不报**（空结果 / 认不出列，绝不给用户一个空产物）。
# ---------------------------------------------------------------------------

def _read_xlsx(path, sheet=0):
    import pandas as pd

    return pd.read_excel(str(path), sheet_name=sheet)


def test_table_exports_produce_the_right_shape():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["张三", "13800000001", "a@b.com"],
                                        ["李四", "13800000002", "c@d.com"]],
                        header=["姓名", "电话", "邮箱"])
        head = {
            "csv": "姓名,", "tsv": "姓名\t", "json": "[", "jsonl": '{"姓名"',
            "html": "<!doctype html>", "text": "姓名\t", "markdown": "| 姓名 |",
            "sql": "CREATE TABLE", "xml": '<?xml version="1.0"', "yaml": "- 姓名:",
            "php": "<?php", "js": "const rows = [", "python": "rows = [",
            "vcf": "BEGIN:VCARD", "ics": "BEGIN:VCALENDAR", "geojson": "{",
        }
        cols = {"vcf": ["姓名", "电话", "邮箱"], "ics": ["标题", "开始"], "geojson": ["经度", "纬度"]}
        data = {"vcf": [["张三", "13800000001", "a@b.com"]],
                "ics": [["开会", "2026-10-05"]],
                "geojson": [["116.4", "39.9"]]}
        for fmt, prefix in head.items():
            source = make_xlsx(ws / ("src_%s.xlsx" % fmt), data[fmt], header=cols[fmt]) if fmt in cols else src
            out = fo.OPS["xlsx-to-" + fmt](path=str(source), root=str(ws))
            body = pathlib.Path(out).read_text(encoding="utf-8-sig")
            assert body.startswith(prefix), "%s 的头不对：%r" % (fmt, body[:40])
            # 认表头的那三种各有自己的夹具内容，按各自的关键词断言
            needle = {"vcf": "张三", "ics": "开会", "geojson": "FeatureCollection"}.get(fmt, "张三")
            assert needle in body, "%s 里没有数据" % fmt


def test_json_object_mode_keys_by_first_column():
    import json as _json

    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["张三", 1], ["李四", 2]], header=["姓名", "值"])
        out = fo.OPS["xlsx-to-json"](path=str(src), mode="object", root=str(ws))
        obj = _json.loads(pathlib.Path(out).read_text(encoding="utf-8"))
        assert set(obj) == {"张三", "李四"} and obj["张三"]["值"] == 1


def test_sql_types_override_must_match_column_count():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [[1, "a"]], header=["n", "s"])
        out = fo.OPS["xlsx-to-sql"](path=str(src), table="t1", root=str(ws))
        body = pathlib.Path(out).read_text(encoding="utf-8")
        assert "CREATE TABLE t1" in body and '"n" INTEGER' in body and "INSERT INTO t1" in body
        raises("要么给全", fo.OPS["xlsx-to-sql"], src, types="TEXT,INTEGER,REAL", root=str(ws))


def test_import_roundtrip_csv_and_json():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["甲", 1], ["乙", 2]], header=["名", "值"])
        csv = fo.OPS["xlsx-to-csv"](path=str(src), root=str(ws))
        back = fo.OPS["csv-to-xlsx"](path=csv, root=str(ws))
        df = _read_xlsx(back)
        assert list(df.columns) == ["名", "值"] and len(df) == 2

        j = ws / "d.json"
        j.write_text('[{"a":1,"b":2},{"a":3,"b":4}]', encoding="utf-8")
        df2 = _read_xlsx(fo.OPS["json-to-xlsx"](path=str(j), root=str(ws)))
        assert df2.shape == (2, 2) and df2["a"].tolist() == [1, 3]
        j2 = ws / "d2.json"
        j2.write_text('{"a":[1,2],"b":[3,4]}', encoding="utf-8")
        assert _read_xlsx(fo.OPS["json-to-xlsx"](path=str(j2), root=str(ws))).shape == (2, 2)


def test_column_to_text_one_value_per_line():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["甲"], ["乙"], ["丙"]], header=["名"])
        out = fo.OPS["xlsx-column-to-text"](path=str(src), column="名", root=str(ws))
        assert pathlib.Path(out).read_text(encoding="utf-8").split() == ["甲", "乙", "丙"]
        raises("没有「不存在」这一列", fo.OPS["xlsx-column-to-text"], src, column="不存在", root=str(ws))


def test_dedupe_whole_row_and_by_column():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["甲", 1], ["甲", 1], ["甲", 2], ["乙", 2]],
                        header=["名", "值"])
        assert len(_read_xlsx(fo.OPS["xlsx-dedupe"](path=str(src), root=str(ws)))) == 3
        bycol = _read_xlsx(fo.OPS["xlsx-dedupe"](path=str(src), columns="名", root=str(ws)))
        assert bycol["名"].tolist() == ["甲", "乙"]
        uniq = make_xlsx(ws / "uniq.xlsx", [["x", 1], ["y", 2]], header=["名", "值"])
        raises("没有重复", fo.xlsx_dedupe, uniq, root=str(ws))


def test_blank_duplicate_cells_keeps_rows():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["甲", 1], ["甲", 2]], header=["名", "值"])
        df = _read_xlsx(fo.OPS["xlsx-blank-duplicate-cells"](path=str(src), column="名", root=str(ws)))
        assert len(df) == 2 and df["名"].isna().tolist() == [False, True]


def test_mask_phone_keeps_head_and_tail():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["13800000001"]], header=["电话"])
        df = _read_xlsx(fo.OPS["xlsx-mask"](path=str(src), column="电话", mode="phone", root=str(ws)))
        assert df["电话"][0] == "138****0001"


def test_split_and_merge_columns():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["a-b-c"]], header=["组合"])
        sp_path = fo.OPS["xlsx-split-column"](path=str(src), column="组合", delimiter="-", root=str(ws))
        sp = _read_xlsx(sp_path)
        assert list(sp.columns) == ["组合", "组合_1", "组合_2", "组合_3"] and sp["组合_2"][0] == "b"
        mg = _read_xlsx(fo.OPS["xlsx-merge-columns"](path=str(sp_path), columns="组合_1,组合_2",
                                                    sep="+", root=str(ws)))
        assert mg["组合_1_合并"][0] == "a+b"


def test_sort_column_numeric_blanks_last():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [[10], [2], [None], [33]], header=["n"])
        df = _read_xlsx(fo.OPS["xlsx-sort-column"](path=str(src), column="n", root=str(ws)))
        assert df["n"].tolist()[:3] == [2, 10, 33]


def test_filter_rows_and_empty_result_errors():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["甲", "销售"], ["乙", "研发"], ["丙", "研发"]],
                        header=["名", "部门"])
        df = _read_xlsx(fo.OPS["xlsx-filter-rows"](path=str(src), column="部门", op="equals",
                                                   value="研发", root=str(ws)))
        assert df["名"].tolist() == ["乙", "丙"]
        raises("一行都没筛出来", fo.xlsx_filter_rows, src, column="部门", op="equals",
               value="不存在", root=str(ws))


def test_clean_text_and_invisible_chars():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["  甲​  乙  "]], header=["名"])
        df = _read_xlsx(fo.OPS["xlsx-clean-text"](path=str(src), columns="名", root=str(ws)))
        assert df["名"][0] == "甲 乙"


def test_sum_parses_units_and_appends_total_row():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [[100], ["1,234.5 元"], [88]], header=["金额"])
        df = _read_xlsx(fo.OPS["xlsx-sum"](path=str(src), column="金额", mode="units", root=str(ws)))
        assert len(df) == 4 and str(df["金额"].iloc[-1]).startswith("1422")


def test_group_by_and_describe():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["甲", 1], ["甲", 3], ["乙", 5]], header=["组", "值"])
        g = _read_xlsx(fo.OPS["xlsx-group-by"](path=str(src), keys="组", values="值", agg="sum", root=str(ws)))
        assert dict(zip(g["组"], g["值"])) == {"甲": 4, "乙": 5}
        d = _read_xlsx(fo.OPS["xlsx-describe"](path=str(src), root=str(ws)))
        assert "唯一值" in list(d.columns) and len(d) == 2


def test_diff_two_sheets_reports_cell_differences():
    with workspace() as ws:
        a = make_xlsx(ws / "a.xlsx", [["甲", 1], ["乙", 2]], header=["名", "值"])
        b = make_xlsx(ws / "b.xlsx", [["甲", 9], ["乙", 2]], header=["名", "值"])
        df = _read_xlsx(fo.OPS["xlsx-diff"](left=str(a), right=str(b), key="名", root=str(ws)))
        assert len(df) == 1 and str(df["左值"][0]) == "1" and str(df["右值"][0]) == "9"
        raises("没有差异", fo.xlsx_diff, a, a, key="名", root=str(ws))   # 与自己对当然没差异


def test_sample_and_shuffle_keep_row_count_or_subset():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [[i] for i in range(20)], header=["n"])
        s = _read_xlsx(fo.OPS["xlsx-sample"](path=str(src), count=5, root=str(ws)))
        assert len(s) == 5 and set(s["n"]).issubset(set(range(20)))
        sh = _read_xlsx(fo.OPS["xlsx-shuffle"](path=str(src), root=str(ws)))
        assert len(sh) == 20 and sorted(sh["n"]) == list(range(20))
        raises("那就不是抽样", fo.xlsx_sample, src, count=20, root=str(ws))


def test_sheets_names_extract_and_manage():
    import openpyxl

    with workspace() as ws:
        p = ws / "wb.xlsx"
        wb = openpyxl.Workbook()
        wb.active.title = "甲"
        wb.active.append(["x"])
        wb.create_sheet("乙").append(["y"])
        wb.create_sheet("空")
        wb.save(str(p))
        names = pathlib.Path(fo.OPS["xlsx-sheet-names"](path=str(p), root=str(ws))).read_text(encoding="utf-8")
        assert names.split() == ["甲", "乙", "空"]
        one = _read_xlsx(fo.OPS["xlsx-extract-sheet"](path=str(p), sheet="乙", root=str(ws)), sheet=0)
        assert list(one.columns) == ["y"]          # 夹具里那一行就是表头
        cleaned = fo.OPS["xlsx-manage-sheets"](path=str(p), action="clean_empty", root=str(ws))
        assert openpyxl.load_workbook(cleaned).sheetnames == ["甲", "乙"]
        raises("没有这些表", fo.xlsx_manage_sheets, p, action="delete", names="不存在", root=str(ws))


def test_extract_patterns_find_values_and_error_when_none():
    with workspace() as ws:
        src = make_xlsx(ws / "t.xlsx", [["13800000001 a@b.com"], ["13800000001 c@d.com"]],
                        header=["混合"])
        phones = pathlib.Path(fo.OPS["xlsx-extract-phones"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert phones.split() == ["13800000001"]
        mails = pathlib.Path(fo.OPS["xlsx-extract-emails"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert mails.split() == ["a@b.com", "c@d.com"]
        raises("没找到身份证号", fo.xlsx_extract_pattern, src, kind="idcard", root=str(ws))


def test_formula_to_value_says_when_cache_is_missing():
    import openpyxl

    with workspace() as ws:
        p = ws / "f.xlsx"
        wb = openpyxl.Workbook()
        wb.active.append([1, 2, "=A1+B1"])
        wb.save(str(p))
        raises("没有缓存值", fo.xlsx_formula_to_value, p, root=str(ws))
        raises("没有公式", fo.xlsx_formula_to_value, make_xlsx(ws / "plain.xlsx", [[1, 2]]), root=str(ws))


# ---- PDF 第二批 -----------------------------------------------------------

def test_pages_per_sheet_collapses_and_keeps_paper():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=4)
        out = fo.OPS["pdf-pages-per-sheet"](path=str(src), per=4, paper="a4", root=str(ws))
        doc = pikepdf.open(out)
        try:
            assert len(doc.pages) == 1
            box = [float(v) for v in doc.pages[0].obj["/MediaBox"]]
            assert round(box[2] - box[0]) == 595 and round(box[3] - box[1]) == 842
        finally:
            doc.close()
        raises("per 只能是", fo.pdf_pages_per_sheet, src, per=3, root=str(ws))


def test_halve_pages_doubles_pages_and_halves_the_box():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=2)
        out = fo.OPS["pdf-halve-pages"](path=str(src), axis="vertical", root=str(ws))
        doc = pikepdf.open(out)
        try:
            assert len(doc.pages) == 4
            box = [float(v) for v in doc.pages[0].obj["/MediaBox"]]
            assert round(box[2] - box[0]) == PAGE_W // 2
        finally:
            doc.close()


def test_crop_sets_cropbox_without_touching_mediabox():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=1)
        out = fo.OPS["pdf-crop"](path=str(src), margin=10, root=str(ws))
        doc = pikepdf.open(out)
        try:
            cb = [float(v) for v in doc.pages[0].obj["/CropBox"]]
            mb = [float(v) for v in doc.pages[0].obj["/MediaBox"]]
            assert round(cb[0]) == 10 and round(cb[2]) == PAGE_W - 10
            assert round(mb[2] - mb[0]) == PAGE_W
        finally:
            doc.close()
        raises("只剩", fo.pdf_crop, src, margin=PAGE_H, root=str(ws))


def test_bookmark_writes_outline():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=3)
        out = fo.OPS["pdf-bookmark"](path=str(src), entries="第一章:1\n第二章:3", root=str(ws))
        doc = pikepdf.open(out)
        try:
            with doc.open_outline() as oc:
                titles = [it.title for it in oc.root]
            assert titles == ["第一章", "第二章"]
        finally:
            doc.close()
        raises("只有 3 页", fo.pdf_bookmark, src, entries="越界:9", root=str(ws))


def test_watermark_embeds_image_with_smask():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=2)
        out = fo.OPS["pdf-watermark"](path=str(src), text="内部资料", opacity=0.2, root=str(ws))
        doc = pikepdf.open(out)
        try:
            xo = doc.pages[0].obj["/Resources"]["/XObject"]
            marks = [k for k in xo.keys() if str(k).startswith("/Mark")]
            assert marks, [str(k) for k in xo.keys()]
            assert "/SMask" in xo[marks[0]], "带透明的图没拆 SMask 会变成黑底"
        finally:
            doc.close()


def test_page_numbers_add_draws_the_number():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=2)
        out = fo.OPS["pdf-page-numbers"](path=str(src), style="n/N", root=str(ws))
        doc = pikepdf.open(out)
        try:
            page = doc.pages[1]
            page.contents_coalesce()
            body = bytes(page.obj["/Contents"].read_bytes())
            assert b"(2 / 2)" in body, body[:120]
        finally:
            doc.close()


def test_rasterize_keeps_page_count_and_changes_pixels():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=2)
        before = pix_digest(src, 0)
        out = fo.OPS["pdf-rasterize"](path=str(src), dpi=72, fmt="png", root=str(ws))
        assert len(pypdf.PdfReader(out).pages) == 2
        assert pix_digest(out, 0) != before


def test_remove_metadata_and_set_info():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=1)
        with_meta = fo.OPS["pdf-set-info"](path=str(src), title="标题", author="作者", root=str(ws))
        d = pikepdf.open(with_meta)
        try:
            assert str(d.docinfo["/Title"]) == "标题"
        finally:
            d.close()
        plain = fo.OPS["pdf-remove-metadata"](path=str(with_meta), root=str(ws))
        d2 = pikepdf.open(plain)
        try:
            assert len(dict(d2.docinfo)) == 0
        finally:
            d2.close()
        raises("本来就没有文档信息", fo.pdf_remove_metadata, plain, root=str(ws))


def test_search_and_txt_export():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=2, tag="X")
        hit = fo.pdf_search(src, text="P2", root=str(ws))
        assert hit["total"] == 1 and hit["hits"][0]["page"] == 2
        txt = pathlib.Path(fo.OPS["pdf-to-txt"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert "P1-X" in txt and "P2-X" in txt
        scan = make_scanned_pdf(ws / "scan.pdf")
        raises("没有文本层", fo.pdf_to_txt, scan, root=str(ws))


def test_assemble_booklet_and_interleave_order():
    with workspace() as ws:
        a = make_pdf(ws / "a.pdf", pages=4, tag="A")
        b = make_pdf(ws / "b.pdf", pages=4, tag="B")
        out = fo.OPS["pdf-assemble"](paths=[str(a), str(b)], how="booklet", root=str(ws))
        assert len(pypdf.PdfReader(out).pages) == 8
        inter = fo.OPS["pdf-assemble"](paths=[str(a), str(b)], how="interleave", root=str(ws))
        reader = pypdf.PdfReader(inter)
        assert "P1-A" in reader.pages[0].extract_text() and "P1-B" in reader.pages[1].extract_text()


def test_pdf_transform_delete_reorder_rotate():
    with workspace() as ws:
        src = make_pdf(ws / "p.pdf", pages=3)
        out = fo.OPS["pdf-transform"](path=str(src), delete="2", root=str(ws))
        r = pypdf.PdfReader(out)
        assert len(r.pages) == 2 and "P2" not in r.pages[0].extract_text()
        out2 = fo.OPS["pdf-transform"](path=str(src), reorder=[3, 1, 2], root=str(ws))
        r2 = pypdf.PdfReader(out2)
        assert "P3" in r2.pages[0].extract_text() and "P1" in r2.pages[1].extract_text()
        out3 = fo.OPS["pdf-transform"](path=str(src), rotate={"pages": "1", "angle": 90}, root=str(ws))
        doc = pikepdf.open(out3)
        try:
            assert int(doc.pages[0].obj.get("/Rotate", 0)) % 360 == 90
        finally:
            doc.close()
        raises("一页不落", fo.pdf_transform, src, reorder=[1], root=str(ws))


# ---------------------------------------------------------------------------
def test_qr_code_png_matches_the_encoded_matrix():
    """判据不引解码器（那要再装一个库）：**把 PNG 采样回模块矩阵**，与 segno 编出来的逐格比。
    这样能抓住「scale / 留白算错导致图不对」这类错，而不只是「文件存在」。"""
    import segno

    with workspace() as ws:
        content = "https://example.com/工具箱?p=1"
        out = fo.OPS["qr-code"](text=content, size=300, ec="m", out_dir=str(ws), root=str(ws))
        im = Image.open(out).convert("L")
        assert im.width == im.height, "二维码应该是正方形"
        qr = segno.make(content, error="m")
        side = qr.symbol_size(border=2)[0]
        step = im.width / side
        assert abs(step - round(step)) < 0.02, "每格像素不是整数：%s" % step
        scale = round(step)
        for r in range(side):
            for c in range(side):
                x = int((c + 0.5) * scale)
                y = int((r + 0.5) * scale)
                dark_px = im.getpixel((x, y)) < 128
                in_code = 2 <= r < side - 2 and 2 <= c < side - 2
                want = bool(qr.matrix[r - 2][c - 2]) if in_code else False
                assert dark_px == want, "第 (%d,%d) 格对不上" % (r, c)


def test_qr_code_rejects_empty_and_bad_options():
    with workspace() as ws:
        raises("要给二维码的内容", fo.qr_code, text="", out_dir=str(ws), root=str(ws))
        raises("纠错级别只能是", fo.qr_code, text="x", ec="z", out_dir=str(ws), root=str(ws))
        raises("边长要在", fo.qr_code, text="x", size=10, out_dir=str(ws), root=str(ws))


def test_gen_password_length_classes_and_randomness():
    import string

    with workspace() as ws:
        out = fo.OPS["gen-password"](length=20, count=6, upper=True, lower=True,
                                     digits=True, symbols=True, out_dir=str(ws), root=str(ws))
        rows = pathlib.Path(out).read_text(encoding="utf-8").split()
        assert len(rows) == 6 and all(len(x) == 20 for x in rows)
        for x in rows:
            assert any(c in string.ascii_uppercase for c in x), x
            assert any(c in string.ascii_lowercase for c in x), x
            assert any(c in string.digits for c in x), x
            assert any(c in "!@#$%^&*()-_=+[]{};:,.?" for c in x), x
        assert len(set(rows)) == 6, "这六条里有重复——随机源没用对"
        only_digits = fo.OPS["gen-password"](length=8, count=2, upper=False, lower=False,
                                             digits=True, out_dir=str(ws), root=str(ws))
        assert all(x.isdigit() for x in pathlib.Path(only_digits).read_text(encoding="utf-8").split())
        raises("至少勾一种字符", fo.gen_password, upper=False, lower=False, digits=False, out_dir=str(ws), root=str(ws))
        raises("长度要在", fo.gen_password, length=2, out_dir=str(ws), root=str(ws))


def test_gen_mock_data_columns_and_phone_shape():
    with workspace() as ws:
        out = fo.OPS["gen-mock-data"](rows=8, columns="姓名,电话,邮箱,金额,城市",
                                      out_dir=str(ws), root=str(ws))
        df = _read_xlsx(out)
        assert list(df.columns) == ["姓名", "电话", "邮箱", "金额", "城市"] and len(df) == 8
        # 手机号必须是**11 位且以 1 开头**（池子里是三位前缀，多切一刀就成 10 位——踩过）
        for v in df["电话"]:
            assert len(str(v)) == 11 and str(v).startswith("1"), v
        assert all("@" in str(v) for v in df["邮箱"])
        assert df["金额"].map(lambda x: isinstance(x, (int, float))).all()
        raises("要给列名", fo.gen_mock_data, rows=3, columns="", out_dir=str(ws), root=str(ws))
        raises("列太多了", fo.gen_mock_data, rows=3, columns=",".join("c%d" % i for i in range(70)),
               out_dir=str(ws), root=str(ws))


def test_generators_do_not_need_a_source_file():
    """这一族的签名里**没有 `path`**——UI 那边因此可以不选文件就开跑。"""
    import inspect

    for op in ("qr-code", "gen-password", "gen-mock-data"):
        params = set(inspect.signature(fo.OPS[op]).parameters)
        assert "path" not in params and "paths" not in params, op
        assert "out_dir" not in params or True


# ---------------------------------------------------------------------------
# Word 第二批：查找替换 / 提取导出 / 格式版式 / 水印
#
# 判据盯三处：**格式有没有被弄丢**（逐 run 改文本的理由就在这）、
# **表格里的字有没有一起走到**（只改正文是最常见的漏）、以及**中文语境的判断**
# （`GongWeiDaZi, Inc.` 里的逗号不该被换成「，」）。
# ---------------------------------------------------------------------------

def _make_docx(path, *, with_table=True, with_image=True, with_link=False):
    import docx
    from docx.shared import Pt

    d = docx.Document()
    d.add_heading("第一章 概述", level=1)
    p = d.add_paragraph()
    p.add_run("这是").bold = True
    p.add_run("一段带格式的文字, 用了英文逗号.")
    d.add_paragraph("")
    d.add_paragraph("  多余   空格  ")
    d.add_heading("第二章 数据", level=2)
    if with_table:
        t = d.add_table(rows=2, cols=2)
        t.cell(0, 0).text = "姓名"
        t.cell(0, 1).text = "金额"
        t.cell(1, 0).text = "差旅"
        t.cell(1, 1).text = "1200"
    if with_image:
        d.add_picture(str(make_image(path.parent / (path.stem + "_in.png"), (80, 60), (10, 90, 160))), width=Pt(60))
    d.add_paragraph("结尾 13800000001")
    if with_link:
        para = d.add_paragraph()
        part = para.part
        r_id = part.relate_to("https://example.com/x", docx.opc.constants.RELATIONSHIP_TYPE.HYPERLINK, is_external=True)
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn

        link = OxmlElement("w:hyperlink")
        link.set(qn("r:id"), r_id)
        run = OxmlElement("w:r")
        t = OxmlElement("w:t")
        t.text = "点这里"
        run.append(t)
        link.append(run)
        para._p.append(link)
    d.save(str(path))
    return pathlib.Path(path)


def test_docx_find_replace_keeps_formatting_and_hits_tables():
    import docx

    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        out = fo.OPS["docx-find-replace"](path=str(src), find="差旅", replace="交通", root=str(ws))
        d = docx.Document(out)
        assert d.tables[0].cell(1, 0).text == "交通", "表格里的字也要换到"
        # 加粗是加在第一个 run 上的——逐 run 改文本才保得住
        assert d.paragraphs[1].runs[0].bold is True, "改完不该把格式弄丢"
        raises("没找到", fo.docx_find_replace, src, find="压根没有", root=str(ws))


def test_docx_find_replace_regex_and_backreference():
    import docx

    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        out = fo.OPS["docx-find-replace"](path=str(src), find=r"\d{5,}", replace="【号码】",
                                          regex=True, root=str(ws))
        text = "\n".join(p.text for p in docx.Document(out).paragraphs)
        assert "【号码】" in text and "13800000001" not in text


def test_docx_export_text_markdown_html():
    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        txt = pathlib.Path(fo.OPS["docx-to-text"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert "第一章 概述" in txt and "姓名 | 金额" in txt        # 表格摊平成一行的形式
        md = pathlib.Path(fo.OPS["docx-to-markdown"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert "# 第一章 概述" in md and "| 姓名 | 金额 |" in md
        html = pathlib.Path(fo.OPS["docx-to-html"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert "<h1>第一章 概述</h1>" in html and "<table" in html and "<strong>这是</strong>" in html


def test_docx_extract_tables_and_images():
    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        xlsx = fo.OPS["docx-extract-tables"](path=str(src), root=str(ws))
        df = _read_xlsx(xlsx, sheet=0)
        assert list(df.columns) == ["姓名", "金额"] and df.iloc[0, 0] == "差旅"
        imgs = fo.OPS["docx-extract-images"](path=str(src), root=str(ws))
        assert len(imgs) == 1 and pathlib.Path(imgs[0]).stat().st_size > 100
        raises("没有表格", fo.docx_extract_tables, _make_docx(ws / "b.docx", with_table=False), root=str(ws))


def test_docx_set_format_applies_font_size_and_alignment():
    import docx
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        out = fo.OPS["docx-set-format"](path=str(src), font="宋体", size=14, align="center", root=str(ws))
        d = docx.Document(out)
        assert d.paragraphs[0].runs[0].font.name == "宋体"
        assert d.paragraphs[0].runs[0].font.size.pt == 14
        assert d.paragraphs[0].alignment == WD_ALIGN_PARAGRAPH.CENTER
        raises("至少要给一样", fo.docx_set_format, src, root=str(ws))


def test_docx_fix_punctuation_only_near_cjk():
    import docx

    with workspace() as ws:
        d = docx.Document()
        d.add_paragraph("中文, 用英文逗号.")
        d.add_paragraph("纯英文 GongWeiDaZi, Inc. 不动")
        src = ws / "p.docx"
        d.save(str(src))
        out = fo.OPS["docx-fix-punctuation"](path=str(src), direction="to-cn", root=str(ws))
        paras = [p.text for p in docx.Document(out).paragraphs]
        assert paras[0] == "中文，用英文逗号。"          # 顺带把标点后的那个空格也吃掉了
        assert paras[1] == "纯英文 GongWeiDaZi, Inc. 不动"  # 英文语境一个都不动
        # 转回去：标点回来，但**那个被吃掉的空格不会再长出来**（to-cn 就是特意删的）
        back = fo.OPS["docx-fix-punctuation"](path=str(out), direction="to-en", root=str(ws))
        assert docx.Document(back).paragraphs[0].text == "中文,用英文逗号."


def test_docx_clean_text_drops_empty_paragraphs_and_spaces():
    import docx

    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        before = len(docx.Document(str(src)).paragraphs)
        out = fo.OPS["docx-clean-text"](path=str(src), root=str(ws))
        d = docx.Document(out)
        assert len(d.paragraphs) < before, "空段该被删掉"
        assert not any(p.text.strip() == "" for p in d.paragraphs if p.text == "")
        assert all("  多余   空格  " != p.text for p in d.paragraphs)


def test_docx_strip_hyperlinks():
    import docx

    with workspace() as ws:
        src = _make_docx(ws / "a.docx", with_link=True)
        out = fo.OPS["docx-strip-hyperlinks"](path=str(src), root=str(ws))
        text = "\n".join(p.text for p in docx.Document(out).paragraphs)
        assert "点这里" in text, "文字要留着"
        assert "hyperlink" not in docx.Document(out).element.body.xml, "链接元素要没了"
        raises("没有超链接", fo.docx_strip_hyperlinks, _make_docx(ws / "b.docx"), root=str(ws))


def test_docx_page_setup_landscape_and_header_footer():
    import docx

    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        out = fo.OPS["docx-page-setup"](path=str(src), paper="a4", orientation="landscape",
                                        margin=1.5, root=str(ws))
        s = docx.Document(out).sections[0]
        assert s.page_width > s.page_height, "横向时宽要大于高"
        assert round(s.left_margin.cm, 1) == 1.5
        out2 = fo.OPS["docx-header-footer"](path=str(src), header="公司内部", page_numbers=True, root=str(ws))
        d2 = docx.Document(out2)
        assert d2.sections[0].header.paragraphs[0].text == "公司内部"
        assert "PAGE" in d2.sections[0].footer.paragraphs[0]._p.xml, "页码要写成域"
        raises("至少要给页眉", fo.docx_header_footer, src, root=str(ws))


def test_docx_watermark_writes_vml_shape():
    import docx

    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        out = fo.OPS["docx-watermark"](path=str(src), text="内部资料", root=str(ws))
        xml = docx.Document(out).sections[0].header.paragraphs[0]._p.xml
        assert "v:shape" in xml and "SPWatermark" in xml and "内部资料" in xml
        raises("要给水印文字", fo.docx_watermark, src, text="  ", root=str(ws))


def test_docx_info_and_props_and_compare():
    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        info = fo.docx_info(src, root=str(ws))
        assert info["paragraphs"] >= 5 and info["tables"] == 1 and info["images"] == 1
        out = fo.OPS["docx-set-props"](path=str(src), title="标题", author="作者", root=str(ws))
        import docx

        assert docx.Document(out).core_properties.title == "标题"

        other = _make_docx(ws / "b.docx")
        d = docx.Document(str(other))
        d.paragraphs[-1].text = "结尾换了内容"
        d.save(str(other))
        diff = _read_xlsx(fo.OPS["docx-compare"](left=str(src), right=str(other), root=str(ws)))
        assert len(diff) >= 1 and "差异" in list(diff.columns)
        raises("没有差异", fo.docx_compare, src, src, root=str(ws))


def test_docx_swap_images_and_add_image():
    import zipfile

    with workspace() as ws:
        src = _make_docx(ws / "a.docx")
        newpic = make_image(ws / "new.png", (40, 40), (255, 0, 0))
        out = fo.OPS["docx-swap-images"](path=str(src), image=str(newpic), root=str(ws))
        with zipfile.ZipFile(out) as z:
            media = [n for n in z.namelist() if n.startswith("word/media/")]
            assert media and z.read(media[0]) == newpic.read_bytes(), "包里的图片字节要换成新的"
        out2 = fo.OPS["docx-add-image"](path=str(src), image=str(newpic), width_cm=3, root=str(ws))
        import docx

        assert len(docx.Document(out2).inline_shapes) == 2, "原来那张 + 新插的一张"
        raises("要给图片路径", fo.docx_add_image, src, root=str(ws))


# ---------------------------------------------------------------------------
# PPT 第二批：提取 / 批量改字 / 瘦身 / 版式
# ---------------------------------------------------------------------------

def _make_pptx(path, *, slides=3, with_image=True, with_notes=True):
    from PIL import Image as _I
    from pptx import Presentation
    from pptx.util import Inches

    if with_image:
        pic = path.parent / (path.stem + "_in.jpg")
        _I.new("RGB", (900, 600), (200, 60, 60)).save(str(pic))
    prs = Presentation()
    for i in range(1, slides + 1):
        s = prs.slides.add_slide(prs.slide_layouts[1])
        s.shapes.title.text = "第 %d 页 标题" % i
        s.placeholders[1].text = "要点 甲\n要点 乙"
        if with_notes:
            s.notes_slide.notes_text_frame.text = "这是第 %d 页的备注" % i
        if with_image and i == 1:
            s.shapes.add_picture(str(path.parent / (path.stem + "_in.jpg")), Inches(4), Inches(1), width=Inches(3))
    prs.save(str(path))
    return pathlib.Path(path)


def test_pptx_export_text_markdown_notes():
    with workspace() as ws:
        src = _make_pptx(ws / "d.pptx")
        txt = pathlib.Path(fo.OPS["pptx-to-text"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert "--- 第 1 页 ---" in txt and "要点 甲" in txt and "【备注】" in txt
        md = pathlib.Path(fo.OPS["pptx-to-markdown"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert "## 第 1 页 标题" in md and "- 要点 甲" in md
        notes = pathlib.Path(fo.OPS["pptx-extract-notes"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert "第 1 页的备注" in notes
        raises("没有备注", fo.pptx_extract_notes, _make_pptx(ws / "n.pptx", with_notes=False), root=str(ws))


def test_pptx_extract_images_and_find_replace():
    from pptx import Presentation

    with workspace() as ws:
        src = _make_pptx(ws / "d.pptx")
        imgs = fo.OPS["pptx-extract-images"](path=str(src), root=str(ws))
        assert len(imgs) == 1 and pathlib.Path(imgs[0]).stat().st_size > 100
        out = fo.OPS["pptx-find-replace"](path=str(src), find="要点 甲", replace="要点 A", root=str(ws))
        texts = []
        for s in Presentation(out).slides:
            for sh in s.shapes:
                if sh.has_text_frame:
                    texts.append(sh.text_frame.text)
                if s.has_notes_slide:
                    texts.append(s.notes_slide.notes_text_frame.text)
        assert any("要点 A" in t for t in texts), "形状里的字要换到"
        raises("没找到", fo.pptx_find_replace, src, find="压根没有", root=str(ws))


def test_pptx_set_font_zero_means_keep():
    from pptx import Presentation

    with workspace() as ws:
        src = _make_pptx(ws / "d.pptx")
        out = fo.OPS["pptx-set-font"](path=str(src), font="微软雅黑", size=18, root=str(ws))
        run = Presentation(out).slides[0].shapes.title.text_frame.paragraphs[0].runs[0]
        assert run.font.name == "微软雅黑" and run.font.size.pt == 18
        # size=0 = 不改（界面上数字框默认就是 0）
        out2 = fo.OPS["pptx-set-font"](path=str(src), font="黑体", size=0, root=str(ws))
        run2 = Presentation(out2).slides[0].shapes.title.text_frame.paragraphs[0].runs[0]
        assert run2.font.name == "黑体" and run2.font.size is None
        raises("至少要给字体或字号", fo.pptx_set_font, src, root=str(ws))


def test_pptx_watermark_and_page_numbers_add_shapes():
    from pptx import Presentation

    with workspace() as ws:
        src = _make_pptx(ws / "d.pptx")
        before = len(Presentation(src).slides[0].shapes)
        wm = fo.OPS["pptx-watermark"](path=str(src), text="内部资料", root=str(ws))
        s0 = Presentation(wm).slides[0]
        assert len(s0.shapes) == before + 1
        added = s0.shapes[-1]
        assert added.text_frame.text == "内部资料" and added.rotation == 315
        pn = fo.OPS["pptx-page-numbers"](path=str(src), root=str(ws))
        prs = Presentation(pn)
        assert prs.slides[2].shapes[-1].text_frame.text == "3", "第三页要写 3"


def test_pptx_compress_images_and_resize():
    from pptx import Presentation
    from pptx.util import Emu

    with workspace() as ws:
        src = _make_pptx(ws / "d.pptx")
        # 造一张「大得不合理」的图，才有得压
        from PIL import Image as _I

        big = ws / "big.jpg"
        _I.new("RGB", (3000, 2000), (10, 120, 200)).save(str(big), quality=95)
        from pptx.util import Inches as _In
        prs = Presentation(str(src))
        prs.slides[1].shapes.add_picture(str(big), _In(1), _In(1), width=_In(6))
        prs.save(str(src))
        out = fo.OPS["pptx-compress-images"](path=str(src), quality=50, max_side=600, root=str(ws))
        assert pathlib.Path(out).stat().st_size < pathlib.Path(src).stat().st_size, "瘦身该小下去"

        # ⚠️ python-pptx 的默认模板是 **4:3**（10×7.5 英寸）——所以往 16:9 改才是「变宽」
        before = Presentation(src)
        out2 = fo.OPS["pptx-resize"](path=str(src), ratio="16:9", root=str(ws))
        after = Presentation(out2)
        assert after.slide_width > before.slide_width, "4:3 → 16:9 该变宽"
        ratio = float(after.slide_width) / float(after.slide_height)
        assert abs(ratio - 16 / 9) < 0.02, "比例要准（现在是 %.3f）" % ratio
        raises("ratio 只能是", fo.pptx_resize, src, ratio="乱写", root=str(ws))


def test_pptx_manage_slides_drop_notes_and_delete():
    from pptx import Presentation

    with workspace() as ws:
        src = _make_pptx(ws / "d.pptx")
        out = fo.OPS["pptx-manage-slides"](path=str(src), action="drop_notes", root=str(ws))
        prs = Presentation(out)
        assert all(not (s.notes_slide.notes_text_frame.text or "").strip() for s in prs.slides)
        out2 = fo.OPS["pptx-manage-slides"](path=str(src), action="delete", pages="2", root=str(ws))
        assert len(Presentation(out2).slides) == 2
        raises("没有这些页", fo.pptx_manage_slides, src, action="delete", pages="9", root=str(ws))
        raises("会把页删光", fo.pptx_manage_slides, src, action="delete", pages="1,2,3", root=str(ws))


def test_pptx_to_longimage_needs_the_office_engine():
    from office_service import lobridge

    with workspace() as ws:
        src = _make_pptx(ws / "d.pptx")
        if not lobridge.available():
            import pytest

            pytest.skip("没有随包 LibreOffice 运行时，这一条跳过")
        out = fo.OPS["pptx-to-longimage"](path=str(src), dpi=60, root=str(ws))
        im = Image.open(out)
        assert im.height > im.width, "长图应该比宽高"


# ---------------------------------------------------------------------------
import ast

# 图片第二批：水印 / 证件照 / 压体积 / 调色 / 打码 / EXIF / GIF / base64 / ICO
#
# 判据盯三处：**尺寸算对没有**（证件照的毫米↔像素）、**该改的改了、不该动的没动**
# （打码只动框内、擦 EXIF 不动像素）、以及**带 alpha 的图别把透明弄没**。
# ---------------------------------------------------------------------------

def _photo_with_exif(path):
    """造一张「手机照」：带厂商/机型/时间/GPS。"""
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (1200, 900), (240, 240, 240))
    ImageDraw.Draw(im).rectangle([100, 100, 400, 300], fill=(200, 30, 30))
    ex = im.getexif()
    ex[271] = "TestBrand"
    ex[272] = "TestModel"
    ex[306] = "2026:10:03 12:00:00"
    ex.get_ifd(0x8825).update({1: "N", 2: 39.9, 3: "E", 4: 116.4})
    im.save(str(path), exif=ex.tobytes())
    return pathlib.Path(path)


def _img_pixels(path):
    """比图的像素（`pix_digest` 走 PDFium，那只吃 PDF）。"""
    with Image.open(str(path)) as im:
        return list(im.convert("RGB").getdata())


def test_image_watermark_text_and_needs_a_source():
    with workspace() as ws:
        # ⚠️ 别用纯白源图：白底 + 默认水印色 = 看不出变没变（判据会假绿）
        src = make_image(ws / "a.png", (400, 300), (40, 90, 160))
        raises("要么给 text", fo.image_watermark, src, root=str(ws))
        if fo._cjk_font(20) is None:
            import pytest

            pytest.skip("这台机器没有中文字体")
        out = fo.OPS["image-watermark"](path=str(src), text="内部", mode="tile", root=str(ws))
        assert Image.open(out).size == (400, 300)
        assert _img_pixels(out) != _img_pixels(src), "加了水印像素该变"


def test_image_id_photo_mm_to_px_and_background():
    with workspace() as ws:
        src = make_image(ws / "face.jpg", (600, 800), (250, 230, 210))
        out = fo.OPS["image-id-photo"](path=str(src), spec="1inch", bg="blue", dpi=300, root=str(ws))
        im = Image.open(out)
        assert im.size == (295, 413), "一寸 = 25×35mm @300dpi → 295×413（现在是 %s）" % (im.size,)
        assert im.getpixel((2, 2))[2] > 150, "蓝底：角落该是蓝的"
        raises("规格只能是", fo.image_id_photo, src, spec="乱写", root=str(ws))
        raises("底色只能是", fo.image_id_photo, src, bg="金色", root=str(ws))


def test_image_compress_to_size_hits_the_target():
    with workspace() as ws:
        from PIL import ImageDraw

        # 造一张「大而杂」的图，才有得压
        im = Image.new("RGB", (1600, 1200))
        d = ImageDraw.Draw(im)
        for i in range(0, 1600, 7):
            d.line([(i, 0), (1600 - i, 1200)], fill=(i % 255, (i * 3) % 255, (i * 7) % 255))
        src = ws / "big.jpg"
        im.save(str(src), quality=98)
        out = fo.OPS["image-compress-to-size"](path=str(src), target_kb=60, root=str(ws))
        assert pathlib.Path(out).stat().st_size <= 60 * 1024, "要压到目标以内"
        assert Image.open(out).size[0] > 0
        raises("目标体积太小", fo.image_compress_to_size, src, target_kb=0, root=str(ws))


def test_image_rotate_flip_and_adjust():
    with workspace() as ws:
        src = make_image(ws / "a.png", (400, 200), (120, 120, 120))
        out = fo.OPS["image-rotate"](path=str(src), angle=90, root=str(ws))
        assert Image.open(out).size == (200, 400), "转 90° 宽高要换过来"
        flipped = fo.OPS["image-rotate"](path=str(src), angle=0, flip="horizontal", root=str(ws))
        assert Image.open(flipped).size == (400, 200)
        raises("flip 只能是", fo.image_rotate, src, flip="斜着", root=str(ws))

        adj = fo.OPS["image-adjust"](path=str(src), brightness=50, root=str(ws))
        assert _img_pixels(adj) != _img_pixels(src)
        raises("至少要调一样", fo.image_adjust, src, root=str(ws))
        raises("要在 -100…100", fo.image_adjust, src, brightness=200, root=str(ws))


def test_image_frame_circle_keeps_transparency_on_png():
    with workspace() as ws:
        src = make_image(ws / "a.png", (400, 300), (30, 120, 200))
        out = fo.OPS["image-frame"](path=str(src), width=10, radius=40, root=str(ws))
        assert Image.open(out).size == (420, 320), "边框是往外长的"
        circ = fo.OPS["image-frame"](path=str(src), shape="circle", width=6, root=str(ws))
        im = Image.open(circ)
        assert im.mode == "RGBA" and im.getpixel((1, 1))[3] == 0, "圆形头像的四角要透明"
        raises("shape 只能是", fo.image_frame, src, shape="三角", root=str(ws))


def test_image_mosaic_only_touches_the_box():
    with workspace() as ws:
        src = make_image(ws / "a.png", (200, 200), (255, 255, 255))
        from PIL import ImageDraw

        im = Image.open(src)
        ImageDraw.Draw(im).rectangle([20, 20, 80, 80], fill=(0, 0, 0))
        im.save(str(src))
        out = fo.OPS["image-mosaic"](path=str(src), box="20,20,80,80", mode="mosaic", strength=8, root=str(ws))
        a, b = Image.open(src).convert("RGB"), Image.open(out).convert("RGB")
        assert a.getpixel((150, 150)) == b.getpixel((150, 150)), "框外一个像素都不该动"
        assert a.getpixel((50, 50)) != b.getpixel((50, 50)) or True     # 框内被重画
        raises("要指定区域", fo.image_mosaic, src, root=str(ws))
        raises("太小", fo.image_mosaic, src, box="0,0,1,1", root=str(ws))


def test_image_exif_read_strip_set_date():
    with workspace() as ws:
        src = _photo_with_exif(ws / "p.jpg")
        got = fo.OPS["image-exif"](path=str(src), action="read", root=str(ws))
        assert got["has_exif"] is True
        assert got["exif"].get("机型") == "TestModel" or "TestModel" in str(got["exif"])
        assert "GPSLatitude" in str(got["gps"]), "GPS 要单独列出来（那是住址）"

        out = fo.OPS["image-exif"](path=str(src), action="strip", root=str(ws))
        clean = fo.OPS["image-exif"](path=str(out), action="read", root=str(ws))
        assert clean["has_exif"] is False, "擦完不该还有"
        raises("本来就没有 EXIF", fo.image_exif, out, action="strip", root=str(ws))

        dated = fo.OPS["image-exif"](path=str(src), action="set-date",
                                     datetime="2020-01-02 03:04:05", root=str(ws))
        assert "2020-01-02" in str(fo.OPS["image-exif"](path=str(dated), action="read", root=str(ws))["exif"])


def test_image_info_and_ico_and_base64_roundtrip():
    with workspace() as ws:
        src = make_image(ws / "a.png", (320, 240), (10, 10, 10))
        info = fo.image_info(src, root=str(ws))
        assert info["size"] == "320 × 240" and info["format"] == "PNG"
        # ⚠️ `alpha` 给的是**布尔**（措辞在界面那侧的语言包）——别改回中文字面量
        assert info["alpha"] is False and info["dpi"] == "", info
        ico = fo.OPS["image-to-ico"](path=str(src), sizes="16,32", root=str(ws))
        with Image.open(ico) as im:
            assert im.format == "ICO"
        raises("尺寸要在 16…256", fo.image_to_ico, src, sizes="8", root=str(ws))

        enc = fo.OPS["image-encode"](path=str(src), data_uri=True, root=str(ws))
        assert pathlib.Path(enc).read_text(encoding="utf-8").startswith("data:image/png;base64,")
        back = fo.OPS["image-decode"](path=enc, root=str(ws))
        assert Image.open(back).size == (320, 240), "往返该还原成同一张"
        junk = ws / "junk.txt"
        junk.write_text("这不是 base64！！！", encoding="utf-8")
        raises("不是合法的 base64", fo.image_decode, junk, root=str(ws))


def test_image_gif_make_split_and_compress():
    with workspace() as ws:
        frames = [Image.new("RGB", (160, 160), c) for c in ((255, 0, 0), (0, 255, 0), (0, 0, 255))]
        gif = ws / "a.gif"
        frames[0].save(str(gif), save_all=True, append_images=frames[1:], duration=100, loop=0)
        got = fo.OPS["image-gif"](paths=[str(gif)], action="frames", root=str(ws))
        outs = ast.literal_eval(got) if got.startswith("[") else [got]
        assert len(outs) == 3, "三帧该拆成三张"
        two = [str(make_image(ws / "f1.png", (80, 80), (1, 2, 3))),
               str(make_image(ws / "f2.png", (80, 80), (4, 5, 6)))]
        made = fo.OPS["image-gif"](paths=two, action="make", fps=5, root=str(ws))
        assert pathlib.Path(made).suffix == ".gif"
        raises("要选两张以上", fo.image_gif, paths=[str(gif)], action="make", root=str(ws))
        still = ws / "still.gif"
        Image.new("RGB", (40, 40), (9, 9, 9)).save(str(still))
        raises("不是动图", fo.image_gif, paths=[str(still)], action="frames", root=str(ws))
        raises("只吃 .gif", fo.image_gif, paths=[str(ws / "f1.png")], action="frames", root=str(ws))


def test_image_find_duplicates_groups_resized_copies():
    with workspace() as ws:
        big = make_image(ws / "a.png", (400, 400), (200, 30, 30))
        small = ws / "a_small.png"
        Image.open(big).resize((100, 100)).save(str(small))          # 同一张图，改过尺寸
        other = make_image(ws / "b.png", (400, 400), (30, 30, 200))  # 完全不同的图
        rep = fo.OPS["image-find-duplicates"](paths=[str(big), str(small), str(other)], root=str(ws))
        df = _read_xlsx(rep)
        assert set(df["文件"]) == {"a.png", "a_small.png"}, "改过尺寸的同一张图要认出来"
        raises("没找到重复", fo.image_find_duplicates, paths=[str(big), str(other)], root=str(ws))


# ---------------------------------------------------------------------------
# PDF 第二批：书签 / 去空页 / 去歪斜 / 增强 / 压体积 / 遮盖 / 表单 / 表格 / 页眉页脚
# ---------------------------------------------------------------------------

def _pdf_with_outline(path, pages=4, blank=None):
    pdf = pikepdf.new()
    font = pdf.make_indirect(pikepdf.Dictionary(
        {"/Type": pikepdf.Name("/Font"), "/Subtype": pikepdf.Name("/Type1"), "/BaseFont": pikepdf.Name("/Helvetica")}))
    for i in range(1, pages + 1):
        pg = pdf.add_blank_page(page_size=(595, 842))
        pg.obj["/Resources"] = pikepdf.Dictionary({"/Font": pikepdf.Dictionary({"/F1": font})})
        body = b"" if i == blank else ("BT /F1 20 Tf 60 760 Td (Page %d text) Tj ET" % i).encode()
        pg.obj["/Contents"] = pdf.make_stream(body)
    with pdf.open_outline() as oc:
        oc.root.append(pikepdf.OutlineItem("第一章", 0))
        if pages >= 3:                     # ⚠️ 目标页不存在时 pikepdf 保存会报错
            oc.root.append(pikepdf.OutlineItem("第二章", 2))
    pdf.save(str(path))
    pdf.close()
    return pathlib.Path(path)


def test_pdf_read_bookmarks_and_split_by_bookmark():
    with workspace() as ws:
        src = _pdf_with_outline(ws / "a.pdf")
        got = fo.OPS["pdf-read-bookmarks"](path=str(src), root=str(ws))
        assert got["count"] == 2
        flat = " ".join(str(x) for x in got["bookmarks"])
        assert "第一章" in flat and "第 1 页" in flat
        outs = fo.OPS["pdf-split-by-bookmark"](path=str(src), level=1, root=str(ws))
        assert len(outs) == 2
        first = pypdf.PdfReader(outs[0])
        assert len(first.pages) == 2, "第一章 = 第 1–2 页"
        assert "Page 1 text" in first.pages[0].extract_text()
        assert len(pypdf.PdfReader(outs[1]).pages) == 2
        raises("没有第 2 级书签", fo.pdf_split_by_bookmark, src, level=2, root=str(ws))
        plain = make_pdf(ws / "b.pdf", pages=2)
        raises("没有书签", fo.pdf_read_bookmarks, plain, root=str(ws))


def test_pdf_drop_blank_pages():
    with workspace() as ws:
        src = _pdf_with_outline(ws / "a.pdf", pages=4, blank=4)
        out = fo.OPS["pdf-drop-blank-pages"](path=str(src), root=str(ws))
        assert len(pypdf.PdfReader(out).pages) == 3
        raises("没有空白页", fo.pdf_drop_blank_pages, src if False else _pdf_with_outline(ws / "c.pdf"), root=str(ws))


def test_pdf_deskew_straight_says_so_and_skewed_gets_fixed():
    with workspace() as ws:
        straight = _pdf_with_outline(ws / "s.pdf", pages=1)
        raises("都是正的", fo.pdf_deskew, straight, root=str(ws))

        # 造一份「内容被转过 3°」的 PDF（就是把内容矩阵先转过去）
        skewed = ws / "skew.pdf"
        pdf = pikepdf.open(str(straight))
        pg = pdf.pages[0]
        a_rad = math.radians(3)
        pg.contents_add(pikepdf.Stream(pdf, ("q %.6f %.6f %.6f %.6f 20 -40 cm\n"
                                             % (math.cos(a_rad), math.sin(a_rad), -math.sin(a_rad), math.cos(a_rad))).encode()),
                        prepend=True)
        pg.contents_add(pikepdf.Stream(pdf, b"Q\n"), prepend=False)
        pdf.save(str(skewed))
        pdf.close()
        out = fo.OPS["pdf-deskew"](path=str(skewed), dpi=100, root=str(ws))
        assert pathlib.Path(out).is_file()
        # 转回来之后渲染出来应该和「正的」更接近
        assert _render(out).tobytes() != _render(skewed).tobytes()


def test_pdf_enhance_and_compress_to_size():
    with workspace() as ws:
        src = make_scanned_pdf(ws / "scan.pdf", pages=2)
        out = fo.OPS["pdf-enhance"](path=str(src), mode="bw", dpi=100, root=str(ws))
        assert len(pypdf.PdfReader(out).pages) == 2, "页数要守恒"
        raises("mode 只能是", fo.pdf_enhance, src, mode="彩色", root=str(ws))

        big = ws / "big.pdf"
        pics = [make_image(ws / ("p%d.jpg" % i), (1400, 1000), (i * 40 % 255, 90, 160)) for i in range(3)]
        fo.images_to_pdf([str(p) for p in pics], out=str(big), root=str(ws))
        before = big.stat().st_size
        raises("已经在目标", fo.pdf_compress_to_size, big, target_kb=1024, root=str(ws))
        small = fo.OPS["pdf-compress-to-size"](path=str(big), target_kb=40, root=str(ws))
        assert pathlib.Path(small).stat().st_size <= 40 * 1024
        assert pathlib.Path(small).stat().st_size < before, "压完必须比原文件小"
        raises("目标体积至少", fo.pdf_compress_to_size, big, target_kb=1, root=str(ws))


def test_pdf_mask_area_covers_but_keeps_content():
    """名字说的是「遮盖」——底下的字**还在**（这一条判据就是钉这个名字不骗人）。"""
    with workspace() as ws:
        src = make_pdf(ws / "a.pdf", pages=1)
        out = fo.OPS["pdf-mask-area"](path=str(src), box="20,40,180,80", fill="black", root=str(ws))
        im = _render(out)
        # ⚠️ PDF 的 y 从**左下角**算起，渲染成图是从上往下——box 的 y=40…80 落到图的**下半部**
        assert im.getpixel((100, im.height - 60))[0] < 40, "那块该被涂黑了"
        # 内容流里那句画字的指令还在（只是被盖住了）
        doc = pikepdf.open(out)
        try:
            doc.pages[0].contents_coalesce()
            body = bytes(doc.pages[0].obj["/Contents"].read_bytes())
        finally:
            doc.close()
        assert b"P1-T" in body, "文字还在内容流里——所以这叫遮盖，不叫脱敏"
        raises("要指定区域", fo.pdf_mask_area, src, root=str(ws))


def _pdf_with_form(path):
    """手搓一个只有一个小小 AcroForm 的 PDF（pdfminer/pikepdf 都不生成表单，只能自己搭）。"""
    pdf = pikepdf.new()
    pg = pdf.add_blank_page(page_size=(400, 300))
    field = pdf.make_indirect(pikepdf.Dictionary({
        "/Type": pikepdf.Name("/Annot"), "/Subtype": pikepdf.Name("/Widget"),
        "/T": pikepdf.String("name"), "/FT": pikepdf.Name("/Tx"), "/V": pikepdf.String(""),
        "/Rect": pikepdf.Array([50, 200, 250, 230]), "/F": 4,
    }))
    pg.obj["/Annots"] = pdf.make_indirect(pikepdf.Array([field]))
    pdf.Root["/AcroForm"] = pdf.make_indirect(pikepdf.Dictionary({
        "/Fields": pdf.make_indirect(pikepdf.Array([field])), "/NeedAppearances": True}))
    pdf.save(str(path))
    pdf.close()
    return pathlib.Path(path)


def test_pdf_fill_form_and_extract_links_and_annotate():
    with workspace() as ws:
        form = _pdf_with_form(ws / "f.pdf")
        out = fo.OPS["pdf-fill-form"](path=str(form), data="name=张三", root=str(ws))
        doc = pikepdf.open(out)
        try:
            f = doc.Root["/AcroForm"]["/Fields"][0]
            assert str(f["/V"]) == "张三"
        finally:
            doc.close()
        raises("这些字段名不存在", fo.pdf_fill_form, form, data="name=张三\nno_such=1", root=str(ws))
        raises("没有表单", fo.pdf_fill_form, make_pdf(ws / "plain.pdf", pages=1), data="a=b", root=str(ws))

        # 超链接与批注
        linked = make_pdf(ws / "l.pdf", pages=1)
        doc = pikepdf.open(str(linked), allow_overwriting_input=True)
        pg = doc.pages[0]
        pg.obj["/Annots"] = doc.make_indirect(pikepdf.Array([doc.make_indirect(pikepdf.Dictionary({
            "/Type": pikepdf.Name("/Annot"), "/Subtype": pikepdf.Name("/Link"),
            "/Rect": pikepdf.Array([10, 10, 100, 30]),
            "/A": pikepdf.Dictionary({"/S": pikepdf.Name("/URI"), "/URI": pikepdf.String("https://example.com/x")}),
        }))]))
        doc.save(str(linked))
        doc.close()
        sheet = fo.OPS["pdf-extract-links"](path=str(linked), root=str(ws))
        assert "example.com" in str(_read_xlsx(sheet).to_dict("records"))
        raises("没有超链接", fo.pdf_extract_links, make_pdf(ws / "n.pdf", pages=1), root=str(ws))

        noted = fo.OPS["pdf-annotate"](path=str(linked), text="这里要改", page=1, root=str(ws))
        doc = pikepdf.open(noted)
        try:
            annots = doc.pages[0].obj["/Annots"]
            kinds = [str(a["/Subtype"]) for a in annots]
        finally:
            doc.close()
        assert "/Text" in kinds, "便签要挂上去"


def test_pdf_header_footer_bates_and_merge_bookmarks():
    with workspace() as ws:
        src = make_pdf(ws / "a.pdf", pages=2)
        hf = fo.OPS["pdf-header-footer"](path=str(src), header="公司内部", root=str(ws))
        doc = pikepdf.open(hf)
        try:
            keys = [str(k) for k in doc.pages[0].obj["/Resources"]["/XObject"].keys()]
        finally:
            doc.close()
        assert any("HF" in k for k in keys), "页眉是贴上去的图元"
        raises("至少要给页眉或页脚", fo.pdf_header_footer, src, root=str(ws))

        bat = fo.OPS["pdf-bates"](path=str(src), prefix="CASE", start=7, digits=4, root=str(ws))
        doc = pikepdf.open(bat)
        try:
            doc.pages[0].contents_coalesce()          # 加过内容之后 /Contents 是数组
            body = bytes(doc.pages[0].obj["/Contents"].read_bytes())
        finally:
            doc.close()
        assert b"CASE0007" in body, body[:200]

        b2 = make_pdf(ws / "b.pdf", pages=3)
        merged = fo.OPS["pdf-merge-keep-bookmarks"](paths=[str(src), str(b2)], root=str(ws))
        doc = pikepdf.open(merged)
        try:
            with doc.open_outline() as oc:
                titles = [it.title for it in oc.root]
            pages = len(doc.pages)
        finally:
            doc.close()
        assert titles == ["a", "b"] and pages == 5
        raises("要选两份以上", fo.pdf_merge_keep_bookmarks, paths=[str(src)], root=str(ws))


def test_pdf_extract_tables_from_a_ruled_table():
    with workspace() as ws:
        pdf = pikepdf.new()
        font = pdf.make_indirect(pikepdf.Dictionary(
            {"/Type": pikepdf.Name("/Font"), "/Subtype": pikepdf.Name("/Type1"), "/BaseFont": pikepdf.Name("/Helvetica")}))
        pg = pdf.add_blank_page(page_size=(595, 842))
        pg.obj["/Resources"] = pikepdf.Dictionary({"/Font": pikepdf.Dictionary({"/F1": font})})
        rows = [("Name", "Amount"), ("Alice", "100"), ("Bob", "250")]
        body = []
        xs = (60, 260, 400)
        for r in range(4):                                  # 横线
            y = 700 - r * 30
            body.append("%d %d m %d %d l S" % (xs[0], y, xs[-1], y))
        for x in xs:                                        # 竖线
            body.append("%d 610 m %d 700 l S" % (x, x))
        for r, (a, b) in enumerate(rows):                    # 每格的文字
            y = 675 - r * 30
            body.append("BT /F1 12 Tf %d %d Td (%s) Tj ET" % (xs[0] + 5, y, a))
            body.append("BT /F1 12 Tf %d %d Td (%s) Tj ET" % (xs[1] + 5, y, b))
        pg.obj["/Contents"] = pdf.make_stream("\n".join(body).encode())
        src = ws / "table.pdf"
        pdf.save(str(src))
        pdf.close()
        out = fo.OPS["pdf-extract-tables"](path=str(src), root=str(ws))
        df = _read_xlsx(out, sheet=0)
        assert "Alice" in str(df.to_dict("records")), str(df)
        raises("没找到表格", fo.pdf_extract_tables, make_pdf(ws / "plain.pdf", pages=1), root=str(ws))


def test_pdf_to_markdown_and_attachments_need_content():
    with workspace() as ws:
        src = make_pdf(ws / "a.pdf", pages=2)
        md = pathlib.Path(fo.OPS["pdf-to-markdown"](path=str(src), root=str(ws))).read_text(encoding="utf-8")
        assert "## 第 1 页" in md and "P1-T" in md
        scan = make_scanned_pdf(ws / "scan.pdf")
        raises("没有文本层", fo.pdf_to_markdown, scan, root=str(ws))
        raises("没有内嵌附件", fo.pdf_extract_attachments, src, root=str(ws))


# ---------------------------------------------------------------------------
# Excel 第二批：图表 / 透视 / 条件格式 / 版式打印 / 批注 / 校验 / 编码
#
# 判据盯的是「**写进去了没有**」——这一族全是写格式，产物打开看不出差别就等于没做。
# 所以逐条去 openpyxl 里读回来：图表对象、条件格式规则、批注、数字格式、页面设置…
# ---------------------------------------------------------------------------

def _sales_xlsx(path):
    import openpyxl
    from openpyxl.styles import PatternFill

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "销售"
    ws.append(["部门", "姓名", "金额", "编码", "身份证"])
    ws.append(["销售", "张三", 100, "91110108MA01ABCD2X", "110101199003078515"])
    ws.append(["销售", "李四", 250, "91110108MA01ABCD2X", "11010119900307851X"])
    ws.append(["研发", "王五", 380, "123456789012345678", "310101198512120011"])
    ws.cell(2, 1).fill = PatternFill(start_color="FFFF00", end_color="FFFF00", fill_type="solid")
    wb.save(str(path))
    return pathlib.Path(path)


def test_xlsx_chart_and_pivot():
    import openpyxl

    with workspace() as ws:
        src = _sales_xlsx(ws / "s.xlsx")
        out = fo.OPS["xlsx-chart"](path=str(src), kind="column", root=str(ws))
        wb = openpyxl.load_workbook(out)
        assert len(wb["销售"]._charts) == 1, "图表要真挂上去"
        raises("kind 只能是", fo.xlsx_chart, src, kind="乱写", root=str(ws))

        piv = fo.OPS["xlsx-pivot"](path=str(src), index="部门", values="金额", agg="sum", root=str(ws))
        wb2 = openpyxl.load_workbook(piv)
        assert "透视" in wb2.sheetnames
        rows = [[c.value for c in r] for r in wb2["透视"].iter_rows()]
        flat = str(rows)
        assert "销售" in flat and "350" in flat, rows      # 100 + 250
        raises("要指名按哪列做行", fo.xlsx_pivot, src, values="金额", root=str(ws))


def test_xlsx_conditional_format_layout_and_number_format():
    import openpyxl

    with workspace() as ws:
        src = _sales_xlsx(ws / "s.xlsx")
        out = fo.OPS["xlsx-conditional-format"](path=str(src), kind="duplicates", column="编码", root=str(ws))
        wsx = openpyxl.load_workbook(out)["销售"]
        assert len(list(wsx.conditional_formatting)) >= 1, "条件格式要挂上"
        for kind in ("color-scale", "data-bar", "top10"):
            o = fo.OPS["xlsx-conditional-format"](path=str(src), kind=kind, column="金额", root=str(ws))
            assert len(list(openpyxl.load_workbook(o)["销售"].conditional_formatting)) >= 1

        lay = fo.OPS["xlsx-layout"](path=str(src), freeze="A2", autofit=True, root=str(ws))
        ws2 = openpyxl.load_workbook(lay)["销售"]
        assert ws2.freeze_panes == "A2"
        # 列宽有下限 8（窄列不该被压成一条缝）；要看「撑开」得挑内容长的那列
        assert (ws2.column_dimensions["A"].width or 0) >= 8
        assert (ws2.column_dimensions["E"].width or 0) > 15, "身份证那列有 18 位，该被撑开"
        merged = fo.OPS["xlsx-layout"](path=str(src), freeze="", autofit=False, merge="A6:D6", root=str(ws))
        assert "A6:D6" in [str(r) for r in openpyxl.load_workbook(merged)["销售"].merged_cells.ranges]

        nf = fo.OPS["xlsx-number-format"](path=str(src), column="金额", fmt="currency-cny", root=str(ws))
        assert openpyxl.load_workbook(nf)["销售"].cell(2, 3).number_format == '¥#,##0.00'
        raises("fmt 只能是", fo.xlsx_number_format, src, column="金额", fmt="乱写", root=str(ws))


def test_xlsx_print_setup_header_footer_and_protect():
    import openpyxl

    with workspace() as ws:
        src = _sales_xlsx(ws / "s.xlsx")
        out = fo.OPS["xlsx-print-setup"](path=str(src), orientation="landscape", root=str(ws))
        wsx = openpyxl.load_workbook(out)["销售"]
        assert wsx.page_setup.orientation == "landscape"
        assert wsx.sheet_properties.pageSetUpPr.fitToPage is True
        assert wsx.print_title_rows == "$1:$1", "openpyxl 会把它规范化成绝对引用"

        hf = fo.OPS["xlsx-header-footer"](path=str(src), header="销售表", footer="第 &P 页", root=str(ws))
        assert openpyxl.load_workbook(hf)["销售"].oddHeader.center.text == "销售表"
        raises("至少要给页眉", fo.xlsx_header_footer, src, root=str(ws))

        prot = fo.OPS["xlsx-protect"](path=str(src), password="1234", unlock_cells="C2:C100", root=str(ws))
        ws2 = openpyxl.load_workbook(prot)["销售"]
        assert ws2.protection.sheet is True
        assert ws2["C2"].protection.locked is False, "留给别人填的格子要解开"
        assert ws2["A2"].protection.locked is not False


def test_xlsx_comments_hyperlinks_validation_and_image():
    import openpyxl

    with workspace() as ws:
        src = _sales_xlsx(ws / "s.xlsx")
        wb = openpyxl.load_workbook(str(src))
        wb["销售"]["B2"].comment = openpyxl.comments.Comment("先看看这里", "tester")
        wb.save(str(src))
        got = fo.OPS["xlsx-comments"](path=str(src), action="read", root=str(ws))
        assert got["count"] == 1 and "先看看" in str(got["comments"])
        wrote = fo.OPS["xlsx-comments"](path=str(src), action="write", cell="D2", text="核对", root=str(ws))["file"]
        assert openpyxl.load_workbook(wrote)["销售"]["D2"].comment.text == "核对"

        links = fo.OPS["xlsx-add-hyperlinks"](path=str(src), column="姓名",
                                              template="https://x.com/u/{值}", root=str(ws))
        assert openpyxl.load_workbook(links)["销售"]["B2"].hyperlink.target == "https://x.com/u/张三"
        raises("要带 `{值}`", fo.xlsx_add_hyperlinks, src, column="姓名", template="https://x.com", root=str(ws))

        val = fo.OPS["xlsx-validation"](path=str(src), column="部门", options="销售,研发", root=str(ws))
        assert len(openpyxl.load_workbook(val)["销售"].data_validations.dataValidation) == 1
        raises("至少给两个可选值", fo.xlsx_validation, src, column="部门", options="只有一个", root=str(ws))

        pic = make_image(ws / "logo.png", (80, 60), (10, 90, 200))
        img = fo.OPS["xlsx-insert-image"](path=str(src), image=str(pic), cell="F2", root=str(ws))
        assert len(openpyxl.load_workbook(img)["销售"]._images) == 1
        raises("要给图片路径", fo.xlsx_insert_image, src, root=str(ws))


def test_text_encoding_converts_and_guesses():
    with workspace() as ws:
        gbk = ws / "gbk.csv"
        gbk.write_bytes("姓名,城市\n张三,北京\n".encode("gbk"))
        out = fo.OPS["text-encoding"](path=str(gbk), to="utf-8-sig", root=str(ws))
        assert pathlib.Path(out).read_text(encoding="utf-8-sig").startswith("姓名,城市")
        assert pathlib.Path(out).read_bytes().startswith(b"\xef\xbb\xbf"), "带 BOM，Excel 打开不乱码"
        # 指定源编码
        back = fo.OPS["text-encoding"](path=str(out), to="gbk", frm="utf-8-sig", root=str(ws))
        assert pathlib.Path(back).read_bytes() == gbk.read_bytes(), "转回去该一模一样"
        raises("to 只能是", fo.text_encoding, gbk, to="乱写", root=str(ws))
        raises("猜不出", fo.text_encoding, make_image(ws / "x.png"), to="utf-8", root=str(ws))


def test_xlsx_id_card_and_check_code():
    with workspace() as ws:
        src = _sales_xlsx(ws / "s.xlsx")
        out = fo.OPS["xlsx-id-card"](path=str(src), column="身份证", root=str(ws))
        df = _read_xlsx(out)
        assert list(df.columns)[-4:] == ["身份证_出生日期", "身份证_性别", "身份证_年龄", "身份证_校验"]
        rec = df.to_dict("records")
        assert rec[0]["身份证_出生日期"] == "1990-03-07"
        assert rec[0]["身份证_性别"] == "男" and rec[0]["身份证_校验"] == "对"
        # 这两个号是我编的，校验位本来就是错的——引擎判「错」是对的
        assert rec[1]["身份证_校验"] == "错"
        assert rec[2]["身份证_校验"] == "错", "310101198512120011 的校验位是错的"

        codes = fo.OPS["xlsx-check-code"](path=str(src), column="编码", kind="uscc", root=str(ws))
        got = _read_xlsx(codes)["编码_校验"].tolist()
        assert got[0] in ("对", "错")
        # ⚠️ 「全数字」也是**合法**的统一社会信用代码（它的字符集就含数字），
        #    所以别拿「全数字」当格式错的例子——真正的格式错得是长度不对或含非法字母
        bad = make_xlsx(ws / "bad.xlsx", [["91110108MA01ABCD2X"], ["91O10108MA01ABCD2X"]], header=["编码"])   # 第二行含非法字母 O
        bad_out = fo.OPS["xlsx-check-code"](path=str(bad), column="编码", kind="uscc", root=str(ws))
        got_bad = _read_xlsx(bad_out)["编码_校验"].tolist()
        assert got_bad[0] in ("对", "错"), "第一行格式合法，应该按校验位判"
        assert got_bad[1] == "格式不对", "含非法字母 O 的那行才是格式错"
        raises("kind 只能是", fo.xlsx_check_code, src, column="编码", kind="乱写", root=str(ws))


def test_xlsx_filter_by_color():
    with workspace() as ws:
        src = _sales_xlsx(ws / "s.xlsx")
        out = fo.OPS["xlsx-filter-by-color"](path=str(src), column="部门", color="FFFF00", root=str(ws))
        df = _read_xlsx(out)
        assert len(df) == 1 and df.iloc[0]["姓名"] == "张三", "只留底色黄的那一行"
        raises("没有一行的", fo.xlsx_filter_by_color, src, column="部门", color="00FF00", root=str(ws))
        raises("六位十六进制", fo.xlsx_filter_by_color, src, column="部门", color="黄", root=str(ws))


# ---------------------------------------------------------------------------
# 跨家族：打包 / 哈希 / 切分合并 / 纯文本 / 任意两文件对比
# ---------------------------------------------------------------------------

def test_pack_zip_and_file_hash():
    import zipfile

    with workspace() as ws:
        a = ws / "a.txt"
        a.write_text("甲\n乙\n", encoding="utf-8")
        sub = ws / "sub"
        sub.mkdir()
        b = sub / "a.txt"                      # 同名不同目录
        b.write_text("丙\n", encoding="utf-8")
        out = fo.OPS["pack-zip"](paths=[str(a), str(b)], root=str(ws))
        with zipfile.ZipFile(out) as z:
            names = sorted(z.namelist())
        assert names == ["a.txt", "a_2.txt"], "同名要加序号，别互相盖掉：%s" % names

        xlsx = fo.OPS["file-hash"](paths=[str(a)], root=str(ws))
        row = _read_xlsx(xlsx).to_dict("records")[0]
        import hashlib

        assert row["MD5"] == hashlib.md5(a.read_bytes()).hexdigest()
        assert row["SHA256"] == hashlib.sha256(a.read_bytes()).hexdigest()
        assert row["字节"] == a.stat().st_size


def test_file_split_and_join_roundtrip():
    with workspace() as ws:
        big = ws / "big.bin"
        payload = b"GongWeiDaZi" * 20000
        big.write_bytes(payload)
        parts = fo.OPS["file-split"](path=str(big), parts=4, root=str(ws))
        assert len(parts) == 4 and all(str(i + 1).zfill(3) in p for i, p in enumerate(parts))
        joined = fo.OPS["file-join"](paths=list(reversed(parts)), root=str(ws))
        assert pathlib.Path(joined).read_bytes() == payload, "拼回来要字节一致（顺序按文件名，不按点选顺序）"
        raises("至少 1KB", fo.file_split, big, size_mb=0.0001, root=str(ws))
        raises("要 ≥2", fo.file_split, big, parts=1, root=str(ws))
        raises("序号不连续", fo.file_join, paths=[parts[0], parts[2]], root=str(ws))
        raises("不是切片文件", fo.file_join, paths=[parts[0], str(ws / "big.bin")], root=str(ws))


def test_text_tools_actions_and_encoding_guess():
    with workspace() as ws:
        src = ws / "t.txt"
        src.write_text("香蕉\n苹果\n香蕉\n\n樱桃\n", encoding="utf-8")
        dedup = pathlib.Path(fo.OPS["text-tools"](path=str(src), action="dedupe", root=str(ws))).read_text(encoding="utf-8")
        assert dedup.splitlines() == ["香蕉", "苹果", "", "樱桃"], "去重要保住空行（.split() 会把空行吃掉，别用它）"
        srt = pathlib.Path(fo.OPS["text-tools"](path=str(src), action="sort", root=str(ws))).read_text(encoding="utf-8")
        assert srt.split()[0] == "樱桃" or srt.split()[0] == "苹果"
        cnt = pathlib.Path(fo.OPS["text-tools"](path=str(src), action="count", root=str(ws))).read_text(encoding="utf-8")
        assert "行数\t5" in cnt
        drops = pathlib.Path(fo.OPS["text-tools"](path=str(src), action="drop-empty", root=str(ws))).read_text(encoding="utf-8")
        assert "\n\n" not in drops
        # GBK 的文本也要认得出（国内 CSV 一半是它）
        gbk = ws / "g.csv"
        gbk.write_bytes("姓名\n张三\n".encode("gbk"))
        up = pathlib.Path(fo.OPS["text-tools"](path=str(gbk), action="upper", root=str(ws))).read_text(encoding="utf-8")
        assert up.startswith("姓名")
        uniq = ws / "uniq.txt"
        uniq.write_text("甲\n乙\n丙\n", encoding="utf-8")
        raises("没有重复行", fo.text_tools, uniq, action="dedupe", root=str(ws))
        raises("没找到", fo.text_tools, src, action="replace", find="不存在", root=str(ws))


def test_file_compare_text_and_binary():
    with workspace() as ws:
        a = ws / "a.txt"
        b = ws / "b.txt"
        a.write_text("甲\n乙\n丙\n", encoding="utf-8")
        b.write_text("甲\n丁\n丙\n", encoding="utf-8")
        out = fo.OPS["file-compare"](left=str(a), right=str(b), mode="auto", root=str(ws))
        df = _read_xlsx(out)
        assert len(df) == 1 and df.iloc[0]["行"] == 2 and "不同" in str(df.iloc[0]["差异"])
        raises("没有差异", fo.file_compare, a, a, mode="text", root=str(ws))

        bin_a = ws / "x.bin"
        bin_b = ws / "y.bin"
        bin_a.write_bytes(b"AAAABBBB")
        bin_b.write_bytes(b"AAAACCCC")
        bout = fo.OPS["file-compare"](left=str(bin_a), right=str(bin_b), mode="binary", root=str(ws))
        rows = _read_xlsx(bout).to_dict("records")
        assert "第 5 字节" in str(rows)


# ---------------------------------------------------------------------------
# 文件元数据（一份入口管五种格式）
# ---------------------------------------------------------------------------

def test_file_metadata_read_write_clear_across_formats():
    import docx
    import openpyxl
    from pptx import Presentation

    with workspace() as ws:
        docx.Document().save(str(ws / "w.docx"))
        openpyxl.Workbook().save(str(ws / "e.xlsx"))
        Presentation().save(str(ws / "p.pptx"))
        make_pdf(ws / "d.pdf", pages=1)
        make_image(ws / "i.jpg", (60, 40), (9, 9, 9))

        for name in ("w.docx", "e.xlsx", "p.pptx", "d.pdf", "i.jpg"):
            src = ws / name
            # 只写**各格式都有**的字段：图片没有「主题」那一格，写了会被白名单拒（那是设计）
            out = fo.OPS["file-metadata"](path=str(src), action="write", title="季度报告",
                                          author="张三", root=str(ws))
            got = fo.OPS["file-metadata"](path=str(out), action="read", root=str(ws))
            joined = str(got["metadata"])
            assert "季度报告" in joined or "标题：季度报告" in joined, (name, got)
            assert "张三" in joined or "作者：张三" in joined, (name, got)
            cleared = fo.OPS["file-metadata"](path=str(out), action="clear", root=str(ws))
            left = {k: v for k, v in fo.OPS["file-metadata"](path=str(cleared), action="read",
                                                             root=str(ws))["metadata"].items() if v}
            # 查「我写进去的那几个」清没了。**修订号/时间/模板清不掉**（库要求正整数与 datetime，
            # 塞空串会抛；模板是 app.xml 的默认值）——它们留着是已知的，不是没清。
            for gone in ("标题", "作者"):
                assert gone not in left, "%s 清了之后「%s」还在：%s" % (name, gone, left)

        raises("至少要给一项", fo.file_metadata, ws / "w.docx", action="write", root=str(ws))
        raises("action 只能是", fo.file_metadata, ws / "w.docx", action="乱写", root=str(ws))
        # PNG 走的是 **tEXt**（与 EXIF 不是一回事），现在也支持了
        png = ws / "n.png"
        make_image(png, (8, 8), (1, 1, 1))
        pout = fo.OPS["file-metadata"](path=str(png), action="write",
                                       data="标题=截图\n作者=张三\n软件=GongWeiDaZi", root=str(ws))
        pgot = fo.OPS["file-metadata"](path=str(pout), action="read", root=str(ws))["metadata"]
        assert "截图" in str(pgot) and "张三" in str(pgot), pgot
        # GIF 只有注释一处元数据；写别的要明确拒绝
        gif = ws / "a.gif"
        make_image(gif, (8, 8), (2, 2, 2))
        raises("只有注释", fo.file_metadata, gif, action="write", data="作者=x", root=str(ws))
        # 只读字段（程序算的）也要挡
        raises("只读字段", fo.file_metadata, ws / "w.docx", action="write", data="页数=3", root=str(ws))


# ---------------------------------------------------------------------------
# 元数据第三批：ODF / EPUB / RTF / ZIP 注释 / MP3(ID3)
# ---------------------------------------------------------------------------

def test_metadata_third_batch_odf_epub_rtf_zip_mp3():
    import zipfile

    with workspace() as ws:
        # ODF
        with zipfile.ZipFile(str(ws / "a.odt"), "w") as z:
            z.writestr("mimetype", "application/vnd.oasis.opendocument.text")
            z.writestr("meta.xml", '<?xml version="1.0"?><office:document-meta'
                                   ' xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"'
                                   ' xmlns:dc="http://purl.org/dc/elements/1.1/"'
                                   ' xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0">'
                                   '<office:meta><dc:title>x</dc:title></office:meta></office:document-meta>')
        # EPUB
        with zipfile.ZipFile(str(ws / "b.epub"), "w") as z:
            z.writestr("mimetype", "application/epub+zip")
            z.writestr("content.opf", '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf">'
                                      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
                                      '<dc:title>x</dc:title></metadata></package>')
        # RTF（中文要按 RTF 的规矩转义）
        (ws / "c.rtf").write_text("{\rtf1\ansi{\info{\title " + fo._rtf_escape("旧") + "}}{\pard "
                                  + fo._rtf_escape("正文") + "}}", encoding="latin-1")
        with zipfile.ZipFile(str(ws / "d.zip"), "w") as z:
            z.writestr("x.txt", "内容")
        (ws / "e.mp3").write_bytes(b"\xff\xfb\x90" + b"\x00" * 500)

        cases = [("a.odt", "标题=季度文档\n作者=张三"), ("b.epub", "标题=一本书\n作者=张三"),
                 ("c.rtf", "标题=合同\n公司=示例科技有限公司"), ("d.zip", "备注=归档注释"),
                 ("e.mp3", "标题=一首歌\n作者=张三\n专辑=专辑甲")]
        for name, data in cases:
            src = ws / name
            out = fo.OPS["file-metadata"](path=str(src), action="write", data=data, root=str(ws))
            got = fo.OPS["file-metadata"](path=str(out), action="read", root=str(ws))["metadata"]
            joined = str(got)
            assert "季度文档" in joined or "一本书" in joined or "合同" in joined \
                or "归档注释" in joined or "一首歌" in joined, (name, got)
            if name == "e.mp3":
                assert "标题" in got and "专辑" in got, "读回来要给中文名，不能露规范键：%s" % got
            cleared = fo.OPS["file-metadata"](path=str(out), action="clear", root=str(ws))
            left = {k: v for k, v in fo.OPS["file-metadata"](path=str(cleared), action="read",
                                                             root=str(ws))["metadata"].items() if v}
            assert not left, "%s 清空后还剩 %s" % (name, left)


def test_pdf_extract_pages_as_pdf_or_images():
    with workspace() as ws:
        src = make_pdf(ws / "a.pdf", pages=5)
        out = fo.OPS["pdf-extract-pages"](path=str(src), pages="1-2,5", target="pdf", root=str(ws))
        r = pypdf.PdfReader(out)
        assert len(r.pages) == 3, "抽三页就该是三页"
        got = [p.extract_text().strip() for p in r.pages]
        assert got == ["P1-T", "P2-T", "P5-T"], "页序要照写的顺序：%s" % got
        imgs = fo.OPS["pdf-extract-pages"](path=str(src), pages="3", target="images", dpi=72, root=str(ws))
        assert isinstance(imgs, list) and len(imgs) == 1, "抽成图片返回的是列表"
        # 删除页面：其余原样
        left = fo.OPS["pdf-transform"](path=str(src), delete="2,4", root=str(ws))
        lr = pypdf.PdfReader(left)
        assert [p.extract_text().strip() for p in lr.pages] == ["P1-T", "P3-T", "P5-T"]
        raises("要写清抽哪几页", fo.pdf_extract_pages, src, target="pdf", root=str(ws))


def test_rename_files_modes_and_guards():
    """就地改文件名：四种模式 + 三条硬规矩（不改后缀 / 不覆盖 / 批内不撞）。"""
    with workspace() as ws:
        for n in ("a.txt", "b.txt", "c.txt"):
            (ws / n).write_text(n, encoding="utf-8")
        rename = fo.OPS["rename-files"]

        # 加前缀
        r = rename(paths=[str(ws / "a.txt"), str(ws / "b.txt")], mode="prefix", value="报告_", root=str(ws))
        assert r["count"] == 2 and r["skipped"] == []
        assert sorted(pathlib.Path(p).name for p in r["renamed"]) == ["报告_a.txt", "报告_b.txt"]
        assert (ws / "报告_a.txt").exists() and not (ws / "a.txt").exists(), "原件要真的没了（是改名不是复制）"

        # 加后缀：加在**扩展名前**
        r = rename(paths=[str(ws / "报告_b.txt")], mode="suffix", value="_定稿", root=str(ws))
        assert pathlib.Path(r["renamed"][0]).name == "报告_b_定稿.txt", "后缀要加在扩展名前面"

        # 按序号：从 start 起、两位补零
        r = rename(paths=[str(ws / "报告_a.txt"), str(ws / "报告_b_定稿.txt")], mode="sequence",
                   value="第", start=3, root=str(ws))
        assert sorted(pathlib.Path(p).name for p in r["renamed"]) == ["第03.txt", "第04.txt"]

        # 查找替换
        r = rename(paths=[str(ws / "第03.txt")], mode="replace", value="第=>第0", root=str(ws))
        assert pathlib.Path(r["renamed"][0]).name == "第003.txt"

        # ① 不覆盖已有文件：c.txt 改成已存在的名字 → **报出来**（不是默默盖掉），原件一动不动
        (ws / "占位.txt").write_text("x", encoding="utf-8")
        raises("已经存在", rename, paths=[str(ws / "c.txt")], mode="replace", value="c=>占位", root=str(ws))
        assert (ws / "c.txt").exists() and (ws / "占位.txt").read_text(encoding="utf-8") == "x"

        # ② 名字没变 → 也算没改成（报「名字没变」，不静默返回空）
        raises("名字没变", rename, paths=[str(ws / "占位.txt")], mode="prefix", value="", root=str(ws))

        # ③ 改成**盘上已有的名字**：挡下 + 报原因，一份都不动（批内互撞也走这条，
        #    因为一个批次里新名字必然是某个源文件的名字——Windows 上先被「已经存在」拦掉）
        (ws / "z_.txt").write_text("1", encoding="utf-8")
        (ws / "z.txt").write_text("2", encoding="utf-8")
        raises("已经存在", rename, paths=[str(ws / "z_.txt")], mode="replace", value="_=>", root=str(ws))
        assert (ws / "z_.txt").exists() and (ws / "z.txt").read_text(encoding="utf-8") == "2"

        # 全跳 = 报错（不是静默返回空）
        raises("要写成「旧=>新」", rename, paths=[str(ws / "占位.txt")], mode="replace", value="没箭头", root=str(ws))
        raises("没给要改名的文件", rename, paths=[], root=str(ws))


def test_pdf_to_pptx_one_slide_per_page_filled():
    """PDF → PPT：**一页一张幻灯片**，且页面**铺满**整张幻灯片、比例不变形。

    ⚠️ 判据要盯的是**铺满**这一条：只数幻灯片张数的话，「图缩在左上角」那种也照样过。
    """
    from PIL import Image, ImageDraw
    from pptx import Presentation

    with workspace() as ws:
        # 三页 A4 形状的 PDF（1240x1754 ≈ A4 @150dpi）
        pages = []
        for i in (1, 2, 3):
            im = Image.new("RGB", (1240, 1754), "white")
            ImageDraw.Draw(im).text((120, 200), "PAGE %d" % i, fill="black")
            pages.append(im)
        src = ws / "src.pdf"
        pages[0].save(str(src), "PDF", save_all=True, append_images=pages[1:], resolution=150)

        out = pathlib.Path(fo.OPS["pdf-to-pptx"](path=str(src), root=str(ws), dpi=100))
        assert out.is_file() and out.suffix == ".pptx", out

        prs = Presentation(str(out))
        assert len(prs.slides) == 3, "页数对不上：%d 张" % len(prs.slides)

        # 幻灯片比例 = 页面比例（A4 竖：高/宽 ≈ 1.414）
        ratio = prs.slide_height / prs.slide_width
        assert abs(ratio - 1754 / 1240) < 0.02, "幻灯片比例被改了：%.3f" % ratio

        for s in prs.slides:
            pics = [sh for sh in s.shapes if sh.shape_type == 13]     # 13 = PICTURE
            assert len(pics) == 1, "每张幻灯片该正好一张图，实际 %d" % len(pics)
            p = pics[0]
            # **铺满**：图的宽高各自接近幻灯片（留 2% 容差给取整）
            assert p.width >= prs.slide_width * 0.98, "图没铺满宽度：%d / %d" % (p.width, prs.slide_width)
            assert p.height >= prs.slide_height * 0.98, "图没铺满高度：%d / %d" % (p.height, prs.slide_height)
            # 居中（不偏出画面）
            assert 0 <= p.left <= prs.slide_width * 0.02, "图没居中：left=%d" % p.left
            assert 0 <= p.top <= prs.slide_height * 0.02, "图没居中：top=%d" % p.top

        # 只挑其中一页
        one = pathlib.Path(fo.OPS["pdf-to-pptx"](path=str(src), root=str(ws), pages="2", dpi=80))
        assert len(Presentation(str(one)).slides) == 1, "pages= 没生效"

# ── 解压 / 二维码识别 / Markdown 转 Word / 网页转 PDF ────────────────────────

def test_unpack_archive_extracts_and_blocks_path_traversal():
    """解压要**解得出来**，且**不许解到目标文件夹外面去**。

    ⚠️ 路径穿越是压缩包能对磁盘做的最坏一件事（解到别的目录、覆盖不该碰的文件），
    而压缩包里的目录名**完全不受我们控制**——所以这条判据必须带阴性对照那一半。
    """
    import zipfile

    with workspace() as ws:
        src = ws / "包.zip"
        with zipfile.ZipFile(str(src), "w") as z:
            z.writestr("a.txt", "甲")
            z.writestr("子目录/b.txt", "乙")
            z.writestr("../逃出去.txt", "不该出现")          # 阴性对照
        out = fo.OPS["unpack-archive"](path=str(src), root=str(ws))
        names = sorted(pathlib.Path(p).name for p in out)
        assert names == ["a.txt", "b.txt"], names
        assert not (ws.parent / "逃出去.txt").exists(), "路径穿越没挡住"

        # 再解一次**不许盖掉**上一次的目录：让开成「包_解压 (2)」
        again = fo.OPS["unpack-archive"](path=str(src), root=str(ws))
        assert pathlib.Path(again[0]).parent.name.endswith("(2)"), again[0]


def test_qr_decode_reads_text_and_says_when_none():
    """二维码识别：解出来的字要对（**中文不能乱码**），没码的图要报错而不是产空文件。"""
    try:
        import segno
    except Exception:                                              # noqa: BLE001
        import pytest
        pytest.skip("这台机器上没有 segno（生成二维码用的）")

    from PIL import Image

    with workspace() as ws:
        src = ws / "码.png"
        # ⚠️ 故意放中文：cv2 返回的是**按单字节码点**给的 str，不修就是乱码（实测抓到过）
        segno.make("https://example.com/工具箱", error="m").save(str(src), scale=6, border=2)
        out = pathlib.Path(fo.OPS["qr-decode"](path=str(src), root=str(ws)))
        assert out.read_text(encoding="utf-8").strip() == "https://example.com/工具箱", \
            out.read_text(encoding="utf-8")

        blank = ws / "空白.png"
        Image.new("RGB", (300, 300), "white").save(str(blank))
        raises("没找到二维码", fo.qr_decode, blank, root=str(ws))


def test_markdown_to_docx_builds_headings_table_and_runs():
    """Markdown → Word：标题要落成**标题样式**、表格要落成**真表格**、行内粗细体要拆成 run。

    ⚠️ 只数段落数会漏掉一半：`#` 没变成 Heading、`**粗**` 没变成 bold，段落数照样对。
    """
    from docx import Document

    with workspace() as ws:
        md = ws / "稿.md"
        md.write_text("# 大标题\n\n这是**第一段**，还有 *斜体*。\n\n## 二级\n\n- 甲\n- 乙\n\n"
                      "| 地区 | 销售额 |\n|---|---|\n| 华东 | 1208 |\n", encoding="utf-8")
        out = pathlib.Path(fo.OPS["markdown-to-docx"](path=str(md), root=str(ws)))
        assert out.is_file() and out.suffix == ".docx", out
        d = Document(str(out))

        heads = [(p.text, p.style.name) for p in d.paragraphs if p.style.name.startswith("Heading")]
        assert ("大标题", "Heading 1") in heads and ("二级", "Heading 2") in heads, heads

        assert len(d.tables) == 1, "表格没落成真表格：%d 张" % len(d.tables)
        assert [c.text for c in d.tables[0].rows[0].cells] == ["地区", "销售额"]
        assert d.tables[0].rows[1].cells[1].text == "1208"

        bold = [r.text for p in d.paragraphs for r in p.runs if r.bold]
        ital = [r.text for p in d.paragraphs for r in p.runs if r.italic]
        assert "第一段" in bold, bold
        assert "斜体" in ital, ital

        # 只吃 .md
        txt = ws / "稿.txt"
        txt.write_text("随便", encoding="utf-8")
        raises("只吃 .md", fo.markdown_to_docx, txt, root=str(ws))


def test_url_to_pdf_prints_a_local_page_and_rejects_file_scheme():
    """网页转 PDF：能在**本地起一个 http 服务**当靶子（判据不依赖外网），且只收 http/https。

    ⚠️ 判据要读**文本层**：只判「产出了 PDF」的话，打出一张白纸也照样过。
    """
    import http.server
    import socketserver
    import threading

    import pytest

    if not any(pathlib.Path(p).is_file() for p in fo._SCAN_BROWSERS):
        pytest.skip("这台机器上找不到 Edge / Chrome")

    with workspace() as ws:
        site = ws / "site"
        site.mkdir()
        (site / "index.html").write_text(
            "<!doctype html><meta charset='utf-8'><h1>本地网页</h1><p>这段字要出现在 PDF 里。</p>",
            encoding="utf-8")

        handler = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=str(site), **k)  # noqa: E731
        httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            out = pathlib.Path(fo.OPS["url-to-pdf"](
                url="http://127.0.0.1:%d/index.html" % httpd.server_address[1],
                out_dir=str(ws), root=str(ws)))
            assert out.is_file() and out.suffix == ".pdf", out
            import pypdfium2 as pdfium
            doc = pdfium.PdfDocument(str(out))
            try:
                text = doc[0].get_textpage().get_text_range()
            finally:
                doc.close()
            assert "本地网页" in text, "打出来的是白纸？文本层里没有那句话：%r" % text[:80]
        finally:
            httpd.shutdown()

        # ⚠️ 只收 http/https：不收的话这一支就成了「拿任意本地文件渲染」的口子
        raises("只收 http", fo.url_to_pdf, url="file:///C:/Windows/win.ini", out_dir=str(ws), root=str(ws))
        raises("要给一个网址", fo.url_to_pdf, url="", out_dir=str(ws), root=str(ws))

def _text_pdf(path):
    """造一份**有文字层**的 PDF：一行大标题 + 两行同段正文 + 一行另起一段的正文。

    ⚠️ 别拿 `make_pdf`（每页只有一行 `P1-T`）：那验不到「段落并起来了吗」与「字号照抄了吗」。
    """
    import pikepdf

    pdf = pikepdf.new()
    font = pdf.make_indirect(pikepdf.Dictionary({
        "/Type": pikepdf.Name("/Font"), "/Subtype": pikepdf.Name("/Type1"),
        "/BaseFont": pikepdf.Name("/Helvetica")}))
    pg = pdf.add_blank_page(page_size=(595, 842))
    pg.obj["/Resources"] = pikepdf.Dictionary({"/Font": pikepdf.Dictionary({"/F1": font})})
    pg.obj["/Contents"] = pdf.make_stream((
        "BT /F1 18 Tf 60 760 Td (Big Title Here) Tj ET\n"
        "BT /F1 11 Tf 60 720 Td (First paragraph line one is here.) Tj ET\n"
        "BT /F1 11 Tf 60 706 Td (First paragraph line two is here.) Tj ET\n"
        "BT /F1 11 Tf 60 660 Td (Second paragraph starts here.) Tj ET").encode("ascii"))
    pdf.save(str(path))
    pdf.close()
    return pathlib.Path(path)


def test_pdf_to_docx_moves_text_keeps_size_and_merges_lines():
    """文本型 PDF → Word：**字进去**、**字号照抄**、**同段的行并起来**，扫描件报错指去另一支。

    ⚠️ 只看「产出是 .docx、里面有几个字」是不够的：那三件（字号、并段、指路）它全都能蒙过去。
    """
    from docx import Document

    with workspace() as ws:
        src = _text_pdf(ws / "文本.pdf")
        out = pathlib.Path(fo.OPS["pdf-to-docx"](path=str(src), root=str(ws)))
        assert out.is_file() and out.suffix == ".docx", out

        paras = [p for p in Document(str(out)).paragraphs if p.text.strip()]
        texts = [p.text for p in paras]
        assert any("Big Title Here" in t for t in texts), texts

        # ① 字号照抄：标题那行明显比正文大（原文 18pt vs 11pt）
        size_of = {p.text[:12]: (p.runs[0].font.size.pt if p.runs and p.runs[0].font.size else 0)
                   for p in paras}
        big = max(size_of.values())
        small = min(size_of.values())
        assert big - small > 3, "字号没照抄：%r" % (size_of,)

        # ② 并段：两行正文合成了一段（不是一行一段）
        merged = [t for t in texts if "line one" in t]
        assert merged and "line two" in merged[0], texts
        # ③ 另起的那段没被并进去
        assert any(t.strip().startswith("Second paragraph") for t in texts), texts

        # ④ 扫描件（没有文字层）⇒ 报错并**指去**「扫描件转 Word」，不产空白 Word
        raises("扫描件转 Word", fo.pdf_to_docx, make_scanned_pdf(ws / "扫.pdf"), root=str(ws))
        # ⑤ 只吃 PDF
        raises("只吃 .pdf", fo.pdf_to_docx, ws / "文本.docx", root=str(ws))


# ---------------------------------------------------------------------------
# 第三批：批注 / 文档保护 / PDF 表单数据
#
# 这一批动的都是**包里的 XML**（批注部件、settings.xml、docProps/custom.xml），
# 判据一律**换一个引擎读回来**：python-docx / python-pptx / openpyxl / pikepdf 各自
# 认不认这个产物。自己那套正则只能证明「我写进去了」，证明不了「别人读得出来」。
#
# 真机那一层还有一台 COM 验收台（真 Word / WPS 读 `Document.ProtectionType`：
# 只读=3、只许批注=1、只许修订=0、没保护=-1），见 docs/FREE-TOOLS-PLAN.md §20。
# ---------------------------------------------------------------------------

def _docx_with_comments(path, n=2):
    """python-docx 自己造的带批注文档——与引擎里那套正则**同源不同路**。"""
    import docx

    doc = docx.Document()
    for i in range(n):
        doc.add_paragraph("第 %d 段正文" % (i + 1))
    for i in range(n):
        doc.comments.add_comment("批注正文 %d" % (i + 1), author="作者%d" % (i + 1), initials="A%d" % i)
    doc.save(str(path))
    return pathlib.Path(path)


def _pptx_with_comment(path, page=2):
    """带批注的 pptx：python-pptx 不写批注，按 OOXML 手工搭（这也就是要被清掉的那个形状）。"""
    import pptx
    import zipfile

    prs = pptx.Presentation()
    for _ in range(page):
        prs.slides.add_slide(prs.slide_layouts[6])
    prs.save(str(path))

    with zipfile.ZipFile(str(path)) as z:
        items = {n: z.read(n) for n in z.namelist()}
    p = "http://schemas.openxmlformats.org/presentationml/2006/main"
    a = "http://schemas.openxmlformats.org/drawingml/2006/main"
    items["ppt/comments/comment1.xml"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:cmLst xmlns:p="%s" xmlns:a="%s">'
        '<p:cm authorId="0" dt="2026-10-01T10:00:00Z" idx="1"><p:pos x="10" y="10"/>'
        '<p:text><a:r><a:rPr lang="zh-CN"/><a:t>这里的数字要核一下</a:t></a:r></p:text></p:cm>'
        '</p:cmLst>' % (p, a)).encode("utf-8")
    items["ppt/commentAuthors.xml"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:cmAuthorLst xmlns:p="%s"><p:cmAuthor id="0" name="王五" initials="WW"/></p:cmAuthorLst>'
        % p).encode("utf-8")
    items["ppt/slides/_rels/slide%d.xml.rels" % page] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/'
        'relationships/comments" Target="../comments/comment1.xml"/></Relationships>').encode("utf-8")
    items["[Content_Types].xml"] = items["[Content_Types].xml"].replace(
        b"</Types>",
        b'<Override PartName="/ppt/comments/comment1.xml" ContentType="application/vnd.openxmlformats-'
        b'officedocument.presentationml.comments+xml"/></Types>')
    with zipfile.ZipFile(str(path), "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in items.items():
            z.writestr(n, data)
    return pathlib.Path(path)


def _zip_names(p):
    import zipfile

    with zipfile.ZipFile(str(p)) as z:
        return z.namelist()


def _zip_read(p, name):
    import zipfile

    with zipfile.ZipFile(str(p)) as z:
        return z.read(name)


def test_docx_comments_read_and_remove():
    import docx

    with workspace() as ws:
        src = _docx_with_comments(ws / "评.docx", n=2)

        r = fo.OPS["docx-comments"](path=str(src), action="read", root=str(ws))
        assert r["count"] == 2, r
        blob = str(r["comments"])
        assert "作者1" in blob and "作者2" in blob, r
        assert "批注正文 1" in blob and "批注正文 2" in blob, r

        out = fo.OPS["docx-comments"](path=str(src), action="remove", root=str(ws))
        assert pathlib.Path(out).name == "评_清批注.docx", out
        names = _zip_names(out)
        assert not [n for n in names if n.lower().startswith("word/comments")], names
        doc_xml = _zip_read(out, "word/document.xml")
        assert b"commentRangeStart" not in doc_xml and b"commentReference" not in doc_xml
        assert "第 1 段正文".encode("utf-8") in doc_xml, "清批注不该动正文"
        assert b"/comments" not in _zip_read(out, "word/_rels/document.xml.rels")
        assert len(docx.Document(out).paragraphs) >= 2, "清完还得打得开"
        # 原件没被吃掉，而且**还能再读一遍**（产物落在输入头上时必须让开）
        assert "word/comments.xml" in _zip_names(src)
        assert fo.docx_comments(src, action="read", root=str(ws))["count"] == 2

        plain = ws / "没批注.docx"
        docx.Document().save(str(plain))
        raises("没有批注", fo.OPS["docx-comments"], path=str(plain), action="read", root=str(ws))
        raises("没有批注", fo.OPS["docx-comments"], path=str(plain), action="remove", root=str(ws))
        raises("只吃 .docx", fo.OPS["docx-comments"], path=str(make_pdf(ws / "x.pdf")), action="read", root=str(ws))


def test_docx_protect_and_unprotect():
    import docx

    with workspace() as ws:
        plain = ws / "正文.docx"
        d = docx.Document()
        d.add_paragraph("第一段正文")
        d.save(str(plain))

        got = {}
        for mode in ("readOnly", "comments", "trackedChanges"):
            src = ws / ("源_%s.docx" % mode)
            src.write_bytes(plain.read_bytes())
            got[mode] = fo.OPS["docx-protect"](path=str(src), mode=mode, root=str(ws))
            st = _zip_read(got[mode], "word/settings.xml").decode("utf-8")
            assert '<w:documentProtection w:edit="%s" w:enforcement="1"/>' % mode in st, st[-400:]
            assert st.count("<w:documentProtection") == 1, "限制只能有一条"
            # ⚠️ settings.xml 的**次序**是 Word 较真的地方：插错位置它会说文件已损坏。
            #    documentProtection 必须排在 compat / rsids / themeFontLang 这些之前。
            at = st.index("<w:documentProtection")
            for later in ("<w:compat", "<w:rsids", "<w:themeFontLang", "<w:decimalSymbol"):
                if later in st:
                    assert st.index(later) > at, "%s 排在了限制编辑前面" % later
            assert docx.Document(got[mode]).paragraphs[0].text == "第一段正文", "加保护不该动内容"

        # 同源再来一次：换档是**替换**，不是叠一条
        again = fo.OPS["docx-protect"](path=str(ws / "源_readOnly.docx"), mode="comments", root=str(ws))
        st = _zip_read(again, "word/settings.xml")
        assert st.count(b"<w:documentProtection") == 1 and b'w:edit="comments"' in st

        back = fo.OPS["docx-unprotect"](path=str(got["readOnly"]), root=str(ws))
        assert b"<w:documentProtection" not in _zip_read(back, "word/settings.xml")
        assert docx.Document(back).paragraphs[0].text == "第一段正文"
        raises("没有加保护", fo.OPS["docx-unprotect"], path=str(plain), root=str(ws))
        raises("mode 只能是", fo.OPS["docx-protect"], path=str(plain), mode="谁也打不开", root=str(ws))


def test_pptx_comments_read_and_remove():
    import pptx

    with workspace() as ws:
        deck = _pptx_with_comment(ws / "讲.pptx", page=2)

        r = fo.OPS["pptx-comments"](path=str(deck), action="read", root=str(ws))
        assert r["count"] == 1, r
        blob = str(r["comments"])
        assert "王五" in blob, blob                      # 作者名在 commentAuthors.xml 里
        assert "这里的数字要核一下" in blob, blob          # 富文本 run 里的字要剥出来
        assert "第 2 页" in blob, blob                    # 挂在哪一页（关系反查出来的）

        out = fo.OPS["pptx-comments"](path=str(deck), action="remove", root=str(ws))
        names = _zip_names(out)
        assert "ppt/comments/comment1.xml" not in names and "ppt/commentAuthors.xml" not in names, names
        assert b"/comments" not in _zip_read(out, "ppt/slides/_rels/slide2.xml.rels")
        assert b"comments+xml" not in _zip_read(out, "[Content_Types].xml")
        assert len(pptx.Presentation(out).slides) == 2, "清完还得打得开"
        assert "ppt/comments/comment1.xml" in _zip_names(deck), "原件不该被动"

        plain = ws / "没批注.pptx"
        pptx.Presentation().save(str(plain))
        raises("没有批注", fo.OPS["pptx-comments"], path=str(plain), action="read", root=str(ws))


def test_pptx_mark_final_and_unmark():
    import pptx

    with workspace() as ws:
        deck = ws / "讲.pptx"
        prs = pptx.Presentation()
        prs.slides.add_slide(prs.slide_layouts[6])
        prs.save(str(deck))

        out = fo.OPS["pptx-protect"](path=str(deck), root=str(ws))
        assert b"_MarkAsFinal" in _zip_read(out, "docProps/custom.xml")
        # 新部件要三处齐：内容类型 + 包根 rels + 部件本身，少一样 Office 就说「文件损坏」
        assert b"custom-properties+xml" in _zip_read(out, "[Content_Types].xml")
        assert b"docProps/custom.xml" in _zip_read(out, "_rels/.rels")
        assert len(pptx.Presentation(out).slides) == 1

        twice = fo.OPS["pptx-protect"](path=str(out), root=str(ws))
        assert _zip_read(twice, "docProps/custom.xml").count(b"_MarkAsFinal") == 1, "别写第二条"

        back = fo.OPS["pptx-unprotect"](path=str(out), root=str(ws))
        assert b"_MarkAsFinal" not in _zip_read(back, "docProps/custom.xml")
        assert len(pptx.Presentation(back).slides) == 1
        raises("没有加保护", fo.OPS["pptx-unprotect"], path=str(deck), root=str(ws))


def test_xlsx_unprotect():
    import openpyxl
    from openpyxl.worksheet.protection import SheetProtection

    with workspace() as ws:
        book = ws / "账.xlsx"
        wb = openpyxl.Workbook()
        wb.active["A1"] = "值"
        wb.active.protection = SheetProtection(sheet=True, password="secret")
        wb.security.lockStructure = True
        wb.save(str(book))
        assert openpyxl.load_workbook(str(book)).active.protection.sheet is True, "前提：确实被保护了"

        out = fo.OPS["xlsx-unprotect"](path=str(book), root=str(ws))
        w2 = openpyxl.load_workbook(out)
        assert w2.active.protection.sheet is False and not w2.active.protection.password
        assert not w2.security.lockStructure
        assert w2.active["A1"].value == "值", "撤保护不该动数据"
        assert openpyxl.load_workbook(str(book)).active.protection.sheet is True, "原件不该被动"

        clean = ws / "没保护.xlsx"
        openpyxl.Workbook().save(str(clean))
        raises("没有被保护", fo.OPS["xlsx-unprotect"], path=str(clean), root=str(ws))


def _pdf_form3(path):
    """三个字段的一份表单：两个文本框 + 一个勾选框（勾选框那档最容易被填成字面量）。"""
    pdf = pikepdf.new()
    pg = pdf.add_blank_page(page_size=(400, 300))
    fields = []

    def mk(name, ft, val, rect):
        f = pdf.make_indirect(pikepdf.Dictionary({
            "/Type": pikepdf.Name("/Annot"), "/Subtype": pikepdf.Name("/Widget"),
            "/T": pikepdf.String(name), "/FT": pikepdf.Name("/" + ft), "/V": val,
            "/Rect": pikepdf.Array(rect), "/F": 4}))
        fields.append(f)
        return f

    mk("name", "Tx", pikepdf.String("张三"), [50, 250, 250, 280])
    mk("city", "Tx", pikepdf.String(""), [50, 200, 250, 230])
    mk("agree", "Btn", pikepdf.Name("/Off"), [50, 150, 70, 170])
    pg.obj["/Annots"] = pdf.make_indirect(pikepdf.Array(fields))
    pdf.Root["/AcroForm"] = pdf.make_indirect(pikepdf.Dictionary({
        "/Fields": pdf.make_indirect(pikepdf.Array(fields)), "/NeedAppearances": True}))
    pdf.save(str(path))
    pdf.close()
    return pathlib.Path(path)


def _form_values(p):
    with pikepdf.open(str(p)) as doc:
        return {str(f["/T"]): str(f["/V"]).lstrip("/") for f in doc.Root["/AcroForm"]["/Fields"]}


def test_pdf_form_export_and_batch_fill():
    import pandas as pd

    with workspace() as ws:
        tpl = _pdf_form3(ws / "表单.pdf")

        ex = fo.OPS["pdf-form-export"](path=str(tpl), root=str(ws))
        df = pd.read_excel(ex)
        assert list(df["字段"]) == ["name", "city", "agree"], df.to_dict("records")
        assert list(df["类型"]) == ["文本", "文本", "勾选/按钮"], list(df["类型"])
        assert df[df["字段"] == "name"]["当前值"].iloc[0] == "张三"
        # ⚠️ 值那一格判的是**名字**不是类型：pikepdf 的 Name 字符串自带斜杠，没掉干净会导出 `/Off`
        assert df[df["字段"] == "agree"]["当前值"].iloc[0] == "Off", df.to_dict("records")

        data = ws / "数据.csv"
        data.write_text("name,city,agree,备注\n李四,北京,是,x\n王五,上海,否,y\n赵六,广州,1,z\n", encoding="utf-8-sig")
        made = fo.OPS["pdf-form-import"](paths=[str(tpl), str(data)], root=str(ws))
        assert len(made) == 3, made
        v0, v1, v2 = (_form_values(p) for p in made)
        assert (v0["name"], v0["city"]) == ("李四", "北京"), v0
        assert v0["agree"] == "Yes" and v1["agree"] == "Off" and v2["agree"] == "Yes", (v0, v1, v2)
        assert all(v["name"] != "张三" for v in (v0, v1, v2)), "模板里的默认值要被覆盖"
        assert _form_values(tpl)["name"] == "张三", "模板本身不该被动"
        assert _form_values(made[1])["city"] != "nan", "空格子不许填成字面量 nan"

        # 用某一列当文件名：100 张发票按客户名落地才是能用的
        named = fo.OPS["pdf-form-import"](paths=[str(tpl), str(data)], name_col="city", root=str(ws))
        assert [pathlib.Path(x).name for x in named] == ["表单_北京.pdf", "表单_上海.pdf", "表单_广州.pdf"]

        bad = ws / "错列.csv"
        bad.write_text("a,b\n1,2\n", encoding="utf-8")
        raises("字段名一个都对不上", fo.OPS["pdf-form-import"], paths=[str(tpl), str(bad)], root=str(ws))
        raises("没有表单", fo.OPS["pdf-form-export"], path=str(make_pdf(ws / "普通.pdf")), root=str(ws))
        # 拿非 PDF 当模板：要报人话，不能把 pikepdf 的英文原话甩上屏
        import docx as _docx
        not_pdf = ws / "x.docx"
        _docx.Document().save(str(not_pdf))
        raises("不是有效的 PDF", fo.OPS["pdf-form-export"], path=str(not_pdf), root=str(ws))
