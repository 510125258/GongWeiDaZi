# -*- coding: utf-8 -*-
"""`xlsx_to_xlsm_bytes` 的结构断言。

最要紧的一条是 `codeName` 绑定：漏了不会报「需要修复」，而是「能打开但一条宏都跑不起来」
（Excel 会另造孤儿文档模块 → `运行时错误 '429'`）。这种坏法只能靠结构断言钉住，真机 COM 跑不进 CI。

（独立可跑：python test_gongweidazi_xlsm.py）
"""
import io
import pathlib
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

from office_service import gongweidazi_xlsm as sx  # noqa: E402
import openpyxl  # noqa: E402

X = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"


def make_xlsx(wb_xml: str, rels: str, sheets: dict[str, str]) -> bytes:
    """手搭一个最小 xlsx —— 好把「带 x: 前缀」「rels 用绝对 Target」「表顺序≠文件名序」都摆进来。"""
    ct = (f'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="{CT}">'
          '<Default Extension="xml" ContentType="application/xml"/>'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
          "</Types>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", ct)
        z.writestr("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>')
        z.writestr("xl/workbook.xml", wb_xml)
        z.writestr("xl/_rels/workbook.xml.rels", rels)
        for name, body in sheets.items():
            z.writestr(name, body)
    return buf.getvalue()


def sheet_body(pre: str, with_pr: bool) -> str:
    pr = f"<{pre}sheetPr><{pre}outlinePr/></{pre}sheetPr>" if with_pr else ""
    return (f'<?xml version="1.0" encoding="UTF-8"?><{pre}worksheet xmlns:{pre[0]}="{X}">'
            f"{pr}<{pre}sheetData/></{pre}worksheet>")


# officecli 那种：带 x: 前缀、rels 用绝对 Target、表顺序（A→rId3→sheet2）与文件名序相反
WB = (f'<?xml version="1.0" encoding="UTF-8"?><x:workbook xmlns:x="{X}" xmlns:r="{R}">'
      "<x:workbookPr/>"
      '<x:sheets><x:sheet name="甲" sheetId="1" r:id="rId3"/><x:sheet name="乙" sheetId="2" r:id="rId1"/></x:sheets>'
      "</x:workbook>")
RELS = ('<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml"/>'
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>'
        "</Relationships>")
FIXTURE = dict(
    wb_xml=WB,
    rels=RELS,
    sheets={"xl/worksheets/sheet1.xml": sheet_body("x:", True),    # 乙，已有 sheetPr
            "xl/worksheets/sheet2.xml": sheet_body("x:", False)},   # 甲，无 sheetPr
)


def read_parts(data: bytes) -> dict[str, str]:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return {n: z.read(n).decode("utf-8") if n.endswith((".xml", ".rels")) else ""
                for n in z.namelist()}


def code_names(parts: dict[str, str]) -> dict[str, str]:
    """部件 → 该表 sheetPr/@codeName。"""
    out = {}
    for n, x in parts.items():
        if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n):
            m = re.search(r"sheetPr\b[^>]*?codeName=\"([^\"]+)\"", x)
            out[n] = m.group(1) if m else ""
    return out


def test_officecli_style_binds_in_workbook_order():
    """带前缀 + 绝对 Target + 表顺序反着写：codeName 必须按 workbook 顺序，不按 sheetN.xml 的序号。"""
    parts = read_parts(sx.xlsx_to_xlsm_bytes(make_xlsx(**FIXTURE), code_page=936))
    wb = parts["xl/workbook.xml"]
    assert re.search(r'<x:workbookPr\b[^>]*?codeName="ThisWorkbook"', wb)
    # 第 1 张（甲）落在 sheet2.xml、第 2 张（乙）落在 sheet1.xml
    assert code_names(parts) == {"xl/worksheets/sheet2.xml": "Sheet1",
                                "xl/worksheets/sheet1.xml": "Sheet2"}
    # 已有 sheetPr 的是加属性，不是塞第二个 sheetPr
    assert parts["xl/worksheets/sheet1.xml"].count("<x:sheetPr") == 1
    for x in (wb, parts["xl/worksheets/sheet1.xml"], parts["xl/worksheets/sheet2.xml"]):
        ET.fromstring(x)                      # 改完仍必须是合法 XML


def test_plain_workbook_without_prefix():
    """openpyxl 出来的无前缀、相对 Target 那种，同样要绑上。"""
    wb = openpyxl.Workbook()
    wb.active.title = "一"
    wb.create_sheet("二")
    buf = io.BytesIO()
    wb.save(buf)
    parts = read_parts(sx.xlsx_to_xlsm_bytes(buf.getvalue(), code_page=936))
    assert re.search(r"<workbookPr\b[^>]*?codeName=\"ThisWorkbook\"", parts["xl/workbook.xml"])
    assert set(code_names(parts).values()) == {"Sheet1", "Sheet2"}
    assert all(v for v in code_names(parts).values())


def test_existing_binding_is_not_overwritten():
    """用户/Excel 自己写好的 codeName 不能覆盖。"""
    wb_xml = WB.replace("<x:workbookPr/>", '<x:workbookPr codeName="AlreadyMine"/>')
    body = sheet_body("x:", True).replace("<x:sheetPr>", '<x:sheetPr codeName="KeepMe">')
    fix = dict(FIXTURE, wb_xml=wb_xml, sheets=dict(FIXTURE["sheets"], **{"xl/worksheets/sheet1.xml": body}))
    parts = read_parts(sx.xlsx_to_xlsm_bytes(make_xlsx(**fix), code_page=936))
    assert 'codeName="AlreadyMine"' in parts["xl/workbook.xml"]
    assert code_names(parts)["xl/worksheets/sheet1.xml"] == "KeepMe"


def test_package_still_becomes_macro_enabled():
    """老行为不能被带坏：bin default、macroEnabled 主类型、vbaProject 关系、空工程三件套。"""
    parts = read_parts(sx.xlsx_to_xlsm_bytes(make_xlsx(**FIXTURE), code_page=936))
    assert "application/vnd.ms-office.vbaProject" in parts["[Content_Types].xml"]
    assert "macroEnabled" in parts["[Content_Types].xml"]
    assert "vbaProject.bin" in parts["xl/_rels/workbook.xml.rels"]
    with zipfile.ZipFile(io.BytesIO(sx.xlsx_to_xlsm_bytes(make_xlsx(**FIXTURE), code_page=936))) as z:
        assert "xl/vbaProject.bin" in z.namelist()


def test_odd_workbooks_do_not_crash():
    """没有 workbook.xml / 没有 rels / 表部件缺 —— 不能抛，原样也能转。"""
    bare = io.BytesIO()
    with zipfile.ZipFile(bare, "w") as z:
        z.writestr("[Content_Types].xml", f'<?xml version="1.0"?><Types xmlns="{CT}"/>')
        z.writestr("xl/workbook.xml", f'<?xml version="1.0"?><workbook xmlns="{X}"><sheets/></workbook>')
    assert sx.xlsx_to_xlsm_bytes(bare.getvalue(), code_page=936)


def test_inserted_elements_are_in_schema_order():
    """新插的 workbookPr 要排在 sheets 之前，新插的 sheetPr 要排在 sheetData 之前。"""
    parts = read_parts(sx.xlsx_to_xlsm_bytes(make_xlsx(**FIXTURE), code_page=936))
    wb = parts["xl/workbook.xml"]
    assert wb.index("<x:workbookPr") < wb.index("<x:sheets")
    s2 = parts["xl/worksheets/sheet2.xml"]
    assert s2.index("<x:sheetPr") < s2.index("<x:sheetData")
    assert ET.fromstring(s2).find(f"{{{X}}}sheetPr").get("codeName") == "Sheet1"


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    for name, fn in sorted(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"  ok  {name}")
    print("全部通过")
