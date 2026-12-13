# -*- coding: utf-8 -*-
"""语义层的**名字口径**（用户口径 2026-10-17）。

> 「irt 的维度和指标都应该来自数据源的标题，不要自己造」

本用例钉三件事：

1. 新模型推出来的维度/指标名**逐字就是表头**（不再是 `销售金额合计` / `订单日期月`）；
2. `dataset-inspect` 交出去的清单只含表头那一批（轴名留在模型里给存量定义与下钻用）；
3. 老定义里那些带后缀的名字仍然解得开（`measure_entry` 的兼容分支）。

跑法（不需要 pytest / duckdb）：
    cd apps/client/src-tauri/resources/office-service
    ../bin/python-win-x64/python.exe tests/test_semantic_names.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from office_service import semantic  # noqa: E402
from office_service import query_dsl  # noqa: E402
from office_service import report_schema  # noqa: E402


def _profile():
    return {
        "datasetId": "d1",
        "projectId": "p1",
        "importedAt": "2026-10-17T00:00:00Z",
        "sheets": [{
            "name": "订单",
            "rowCount": 100,
            "columns": [
                {"name": "地区", "type": "string", "distinctCount": 4, "nullRate": 0,
                 "min": "华东", "max": "华南"},
                {"name": "订单日期", "type": "date", "distinctCount": 60, "nullRate": 0,
                 "min": "2026-01-01", "max": "2026-03-01"},
                {"name": "销售金额", "type": "number", "distinctCount": 90, "nullRate": 0,
                 "min": 0, "max": 1000},
                {"name": "成本", "type": "number", "distinctCount": 80, "nullRate": 0,
                 "min": 0, "max": 800},
                {"name": "订单号", "type": "string", "distinctCount": 100, "nullRate": 0,
                 "min": "A0001", "max": "A0100"},
            ],
        }],
    }


def test_model_names_are_headers():
    model = semantic.build(_profile(), {"订单": "订单"})
    assert model.get("modelVersion") == semantic.MODEL_VERSION
    sheet = model["sheets"][0]

    dim_names = [d["name"] for d in sheet["dimensions"]]
    # 表头本身是维度；日期轴仍在模型里（存量定义/下钻要用）
    assert "地区" in dim_names and "订单日期" in dim_names
    assert "订单日期月" in dim_names and "订单日期年" in dim_names

    # 对外清单只交表头那一批
    authored_dims = [d["name"] for d in semantic.authored_dimensions(sheet)]
    assert authored_dims == [d for d in authored_dims if d in {"地区", "订单日期"}]
    assert "订单日期月" not in authored_dims

    measures = [m["name"] for m in sheet["measures"]]
    assert "销售金额" in measures and "成本" in measures and "订单号" in measures
    assert "销售金额合计" not in measures
    assert "记录数" in measures  # 内部兜底还在
    authored_measures = [m["name"] for m in semantic.authored_measures(sheet)]
    assert authored_measures == ["销售金额", "成本", "订单号"]
    assert "记录数" not in authored_measures


def test_measure_expression_by_header():
    model = semantic.build(_profile(), {"订单": "订单"})
    sheet = model["sheets"][0]
    m = semantic.measure_entry(sheet, {c["name"]: c for c in _profile()["sheets"][0]["columns"]}, "销售金额")
    assert m["expression"] == {"agg": "sum", "column": "销售金额"}
    assert m["sourceColumn"] == "销售金额"


def test_legacy_measure_names_still_resolve():
    model = semantic.build(_profile(), {"订单": "订单"})
    sheet = model["sheets"][0]
    phys = {c["name"]: c for c in _profile()["sheets"][0]["columns"]}

    assert semantic.measure_entry(sheet, phys, "销售金额合计")["expression"] == {
        "agg": "sum", "column": "销售金额",
    }
    assert semantic.measure_entry(sheet, phys, "订单号去重数")["expression"] == {
        "agg": "count_distinct", "column": "订单号",
    }
    assert semantic.measure_entry(sheet, phys, "记录数")["expression"] == {"agg": "count"}
    # 不存在的后缀名照样是 None（不要凭空造一个指标出来）
    assert semantic.measure_entry(sheet, phys, "不存在的列合计") is None


def test_query_dsl_accepts_header_names():
    profile = _profile()
    model = semantic.build(profile, {"订单": "订单"})
    q = {
        "sheet": "订单",
        "dimensions": ["地区"],
        "measures": ["销售金额"],
        "limit": 10,
    }
    got = query_dsl.plan(q, model, profile)
    assert "errors" not in got, got
    assert got["columns"] == [
        {"name": "地区", "role": "dimension"},
        {"name": "销售金额", "role": "measure"},
    ]
    assert 'SUM("销售金额")' in got["sql"]

    # 粒度写成对象形态，`column` 是表头
    dated = query_dsl.plan(
        {"sheet": "订单", "dimensions": [{"column": "订单日期", "transform": "month"}],
         "measures": ["销售金额"], "limit": 10},
        model, profile,
    )
    assert "errors" not in dated, dated
    assert "date_trunc('month'" in dated["sql"]

    # **互斥**：同一列同时进维度与指标 → 保存被拒（界面已经在下拉里排掉，这里是最后一道）
    bad = query_dsl.plan(
        {"sheet": "订单", "dimensions": ["销售金额"], "measures": ["销售金额"], "limit": 10},
        model, profile,
    )
    assert bad.get("errors"), bad
    assert any(e.get("code") in ("BAD_FIELD_SHAPE", "MEASURE_IN_FILTER") for e in bad["errors"]), bad


def test_query_dsl_accepts_legacy_names():
    profile = _profile()
    model = semantic.build(profile, {"订单": "订单"})
    got = query_dsl.plan(
        {"sheet": "订单", "dimensions": ["订单日期月"], "measures": ["销售金额合计", "记录数"], "limit": 10},
        model, profile,
    )
    assert "errors" not in got, got
    assert 'date_trunc(\'month\'' in got["sql"]
    assert 'SUM("销售金额")' in got["sql"]
    assert "COUNT(*)" in got["sql"]


def test_table_height_key_is_accepted():
    """`table.height`（固定高度 / 适应内容）必须在白名单里，否则保存直接 BAD_TABLE。"""
    assert "height" in report_schema.TABLE_KEYS


if __name__ == "__main__":
    test_model_names_are_headers()
    test_measure_expression_by_header()
    test_legacy_measure_names_still_resolve()
    test_query_dsl_accepts_header_names()
    test_query_dsl_accepts_legacy_names()
    test_table_height_key_is_accepted()
    print("SEMANTIC NAMES ALL PASS")
