"""语义层：画像（profile.json）→ 维度/度量（metadata.json）。

设计稿 §8。这一层是 LLM 与物理表之间的**唯一边界**：LLM 只说「按地区看销售金额合计」，
名字→列、名字→聚合的映射全在这里。**全是确定性代码，无 LLM 参与**（§10），
所以同一份画像永远推出同一个模型。

推理规则是启发式的，名字则**逐字取自数据源表头**（用户口径 2026-10-17：
「irt 的维度和指标都应该来自数据源的标题，不要自己造」）。日期列仍然额外给出
`订单日期月/年/季/日` 四条**内部轴名**（date 变换要用），但它们不再出现在
`dataset-inspect` 的维度清单里——界面与 AI 看得到的名单只有表头本身。
本阶段没有编辑入口——要改只能改 metadata.json，且会被下次 dataset-model 覆盖。

不用字符串存度量表达式：`{"agg": "sum", "column": "销售金额"}` 是结构化对象，
仓里因此不存在任何「度量表达式字符串」，查询层也就不需要表达式解析器
（解析器漏一个 case 就是一条进 SQL 的路）。
"""
import datetime
import json
import pathlib
import re

# 模型版本：**改推导规则就得抬这个号**。`ensure_model` 见到旧号的 metadata.json 会重建
# （画像复用，不重新扫描数据），否则老库里留着上一版造出来的名字，而新代码只认表头。
MODEL_VERSION = 2

# 上限是为了喂给 LLM 的清单别太长。被截掉的列仍可用物理列名直接查，所以截断不丢能力。
MAX_DIMENSIONS = 15
MAX_MEASURES = 12
DIM_CARD_MAX = 200            # 唯一值超过这个数的文本列分组出来就是一张流水账，不当维度
NUMBER_DIM_CARD_MAX = 20      # 数值当维度只可能是年份/等级这类

_ID_NAME = re.compile(r"号|编号|id|code", re.I)
_AVG_NAME = re.compile(r"率|比|占比|rate|ratio|percent|均价|单价", re.I)

# **存量兼容**（2026-10-17 之前推导出来的名字）：`销售金额合计` / `订单号去重数` /
# `记录数`。新模型只写表头，但这些名字还留在已经落盘的报表定义里，`query_dsl` 必须解得开。
# 日期轴的 `订单日期月/年/季/日` 不走这张表：`_date_axes` 仍留在模型里（见 `_dimensions`）。
_LEGACY_MEASURE_AGGS = {"合计": "sum", "平均": "avg", "去重数": "count_distinct"}
_LEGACY_COUNT_NAME = "记录数"
_DATE_TRANSFORMS = (("month", "月"), ("year", "年"), ("quarter", "季"), ("day", "日"))
COUNT_MEASURE = {"agg": "count"}


def _looks_like_id(name: str) -> bool:
    """编码类字段（订单号/工号/ID）。既排除出维度，也是 COUNT_DISTINCT 度量的判据。"""
    return bool(_ID_NAME.search(str(name)))


def looks_like_date(v) -> bool:
    """文本列能否当日期用。中文 Excel 导出把日期存成文本是常态，不能只认 TIMESTAMP。"""
    s = str(v or "").strip()
    if len(s) < 8:
        return False
    parts = s[:10].replace("/", "-").replace(".", "-").split("-")
    return len(parts) == 3 and all(p.isdigit() for p in parts)


def is_date_like(col: dict) -> bool:
    """画像里的一列能不能当日期用。**看值不看列名**——中文 Excel 导出的日期存在一列叫
    `订单时间` / `下单日` 甚至 `A列` 的文本里都有，认列名的做法在真实数据上全靠不住。

    两处共用这一条判据：`query_dsl`（分组套 `date_trunc`、过滤截到天）与 `datasets`
    的 inspect（告诉设计器哪些列该给日期控件）。各写一份的话，「界面上给了日期控件、
    保存时被拒」就是这么来的。
    """
    if col.get("type") == "date":
        return True
    return col.get("type") == "string" and (looks_like_date(col.get("min")) or looks_like_date(col.get("max")))


def _date_axes(col: dict) -> list[dict]:
    """日期列 → 年/季/月/日四条分组轴。

    不给「原样按时间戳分组」那条：逐条记录的时间戳分出来就是一张流水账，没有分组的意义。
    """
    base = {"column": col.get("name"), "type": "date", "cardinality": int(col.get("distinctCount") or 0)}
    return [{**base, "name": f"{col.get('name')}{suffix}", "transform": unit}
            for unit, suffix in _DATE_TRANSFORMS]


# ---------------------------------------------------------------------------
# 推导
# ---------------------------------------------------------------------------

def _dimensions(sheet: dict) -> list[dict]:
    row_count = int(sheet.get("rowCount") or 0)
    dims: list[dict] = []
    for col in sheet.get("columns") or []:
        if (col.get("nullRate") or 0) >= 1:
            continue  # 整列为空，分组没有意义
        ctype = col.get("type") or "string"
        name = col.get("name") or ""
        distinct = int(col.get("distinctCount") or 0)

        if ctype == "date":
            # **表头本身也是一维**（用户口径 2026-10-17：维度来自数据源标题）。从前这里只给
            # 四条造出来的轴名，于是默认报表一落下来就写着「订单日期月」——数据里没有这个名字。
            if distinct > 1:
                dims.append({"name": name, "column": name, "type": ctype, "cardinality": distinct})
            # 轴名仍留在模型里：存量定义按字符串引用它们，下钻的日期链也靠 `dimensionKinds`
            # 认「同一根轴的下一级」。`dataset_inspect` 只把 `name == column` 的那批交出去，
            # 所以界面上永远看不到它们。
            dims.extend(_date_axes(col))
            continue
        if distinct <= 1 or _looks_like_id(name):
            continue
        if ctype in ("string", "boolean"):
            if distinct <= DIM_CARD_MAX:
                dims.append({"name": name, "column": name, "type": ctype, "cardinality": distinct})
            # 文本存的日期照样给出年/季/月/日轴，查询层用 TRY_CAST 兜住（转不出来的行归 NULL，
            # 不让整条查询挂掉）。列本身仍是字符串维度，按物理列名随时可用。
            if ctype == "string" and (looks_like_date(col.get("min")) or looks_like_date(col.get("max"))):
                dims.extend(_date_axes(col))
        elif ctype == "number" and distinct <= NUMBER_DIM_CARD_MAX and distinct < row_count * 0.5:
            dims.append({"name": name, "column": name, "type": ctype, "cardinality": distinct})

    # 低基数排前面：越少取值越适合当分组轴。
    dims.sort(key=lambda d: d["cardinality"])
    # **上限只卡表头那一批**（`authored`）：轴名现在只是内部用的「同一列换个粒度」，
    # 不该占掉别的列进默认维度的名额。轴名全留着——存量定义与下钻日期链都靠它们。
    authored = [d for d in dims if d.get("name") == d.get("column")]
    axes = [d for d in dims if d.get("name") != d.get("column")]
    return authored[:MAX_DIMENSIONS] + axes


def _measure(col: dict, row_count: int) -> dict | None:
    if (col.get("nullRate") or 0) >= 1:
        return None
    ctype = col.get("type") or "string"
    name = col.get("name") or ""
    distinct = int(col.get("distinctCount") or 0)
    if distinct <= 1:
        return None

    if ctype in ("number", "currency", "percentage"):
        if ctype == "percentage" or _AVG_NAME.search(name):
            agg = "avg"
        else:
            low = col.get("min")
            agg = "sum" if isinstance(low, (int, float)) and not isinstance(low, bool) and low >= 0 else "avg"
    elif ctype == "string" and _looks_like_id(name) and distinct >= 0.95 * row_count:
        agg = "count_distinct"
    else:
        return None

    expr = {"agg": agg, "column": name}
    return {
        # **名字逐字取表头**（用户口径 2026-10-17）。从前是「列名 + 合计/平均/去重数」，
        # 于是右侧指标下拉里念的是 `销售金额合计`，而源表头写的是 `销售金额`。
        # 聚合方式不变（仍在 `expression` 里），只是名字不再另造。
        "name": name,
        "expression": expr,
        "type": ctype if agg != "count_distinct" else "count",
        "sourceColumn": name,
    }


def _measures(sheet: dict) -> list[dict]:
    row_count = int(sheet.get("rowCount") or 0)
    out = [m for m in (_measure(c, row_count) for c in sheet.get("columns") or []) if m]
    out = out[:MAX_MEASURES - 1]
    # `记录数` 只有一个用途：**没有度量时**给新卡片一个合法的兜底（`query_dsl` 也认它）。
    # 它不是源表头，所以 `authored_measures` 不把它交给界面/AI——界面上要计数请用
    # 「自定义聚合」那一档的 `agg: count`。
    out.append({"name": _LEGACY_COUNT_NAME, "expression": dict(COUNT_MEASURE), "type": "count"})
    return out


# ---------------------------------------------------------------------------
# 对外清单：只交**作者能看见的那一批**
# ---------------------------------------------------------------------------

def authored_dimensions(sheet_model: dict | None) -> list[dict]:
    """界面/AI 看得到的维度 = **名字就是源表头**的那些。

    日期轴（`订单日期月/年/季/日`）只是内部的「同一列换个粒度」，`name != column`，
    所以不在这里。存量定义仍按字符串引用它们（`query_dsl` 照旧解得开）。"""
    return [d for d in (sheet_model or {}).get("dimensions") or []
            if d.get("name") and d.get("name") == d.get("column")]


def authored_measures(sheet_model: dict | None) -> list[dict]:
    """界面/AI 看得到的指标 = **名字就是源表头**的那些（`记录数` 不算）。"""
    return [m for m in (sheet_model or {}).get("measures") or []
            if m.get("name") and m.get("sourceColumn") and m.get("name") == m.get("sourceColumn")]


def legacy_measure(name: str, phys: dict | None) -> dict | None:
    """**存量兼容**：老模型写下的带后缀度量名 → 等价的度量条目。

    2026-10-17 之前 `semantic._measure` 把名字拼成 `销售金额合计` / `订单号去重数`，
    并额外给一条 `记录数`。这些名字还留在已落盘的报表定义里；新模型只写表头，所以
    查不到时按后缀还原成同一份 `expression`（聚合与旧规则一致）。"""
    if name == _LEGACY_COUNT_NAME:
        return {"name": name, "expression": dict(COUNT_MEASURE), "type": "count", "legacy": True}
    for suffix, agg in _LEGACY_MEASURE_AGGS.items():
        if not name.endswith(suffix) or len(name) <= len(suffix):
            continue
        column = name[:-len(suffix)]
        src = (phys or {}).get(column)
        if not src:
            return None
        ctype = src.get("type") or "string"
        if agg in ("sum", "avg") and ctype not in ("number", "currency", "percentage"):
            return None
        return {
            "name": name,
            "expression": {"agg": agg, "column": column},
            "type": ctype if agg != "count_distinct" else "count",
            "sourceColumn": column,
            "legacy": True,
        }
    return None


def measure_entry(sheet_model: dict | None, phys: dict | None, name: str) -> dict | None:
    """按名字取指标条目：**精确匹配优先**，查不到再按老后缀还原。

    精确优先很重要：源里真有一列叫「销售金额合计」时，它就是表头本身，不该被当成
    「销售金额 的合计」再剥一次后缀。"""
    for m in (sheet_model or {}).get("measures") or []:
        if m.get("name") == name:
            return m
    return legacy_measure(name, phys)


def infer_sheet(sheet: dict) -> dict:
    return {"dimensions": _dimensions(sheet), "measures": _measures(sheet)}


def build(profile: dict, tables: dict[str, str] | None = None) -> dict:
    """画像 → 语义模型。`tables` 是 sheet 名 → 物理表名（去重后可能带 _2 后缀），
    只有 datasets.py 知道，画像里没有。"""
    tables = tables or {}
    return {
        # 见 `MODEL_VERSION`：`ensure_model` 拿它判「这份 metadata.json 还是不是当前规则推的」。
        "modelVersion": MODEL_VERSION,
        "datasetId": profile.get("datasetId"),
        "projectId": profile.get("projectId"),
        "sourceProfileAt": profile.get("importedAt"),
        "builtAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "sheets": [
            {
                "name": s.get("name"),
                "tableName": tables.get(s.get("name")) or s.get("name"),
                "rowCount": s.get("rowCount") or 0,
                **infer_sheet(s),
            }
            for s in profile.get("sheets") or []
        ],
    }


# ---------------------------------------------------------------------------
# 落盘 / 读取
# ---------------------------------------------------------------------------

def path_of(ddir) -> pathlib.Path:
    return pathlib.Path(ddir) / "metadata.json"


def save(ddir, model: dict) -> pathlib.Path:
    out = path_of(ddir)
    out.write_text(json.dumps(model, ensure_ascii=False, indent=2), encoding="utf-8")
    return out


def load(ddir) -> dict | None:
    """读不到/读坏了都返回 None —— 调用方据此决定重建，而不是让整个查询挂掉。"""
    try:
        return json.loads(path_of(ddir).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None


def find_sheet(model: dict | None, name: str) -> dict | None:
    for s in (model or {}).get("sheets") or []:
        if s.get("name") == name:
            return s
    return None


def find_dimension(sheet: dict | None, name: str) -> dict | None:
    for d in (sheet or {}).get("dimensions") or []:
        if d.get("name") == name:
            return d
    return None


def find_measure(sheet: dict | None, name: str) -> dict | None:
    for m in (sheet or {}).get("measures") or []:
        if m.get("name") == name:
            return m
    return None
