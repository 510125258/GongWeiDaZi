"""查询层：Query DSL 的校验与 SQL 编译（设计稿 §7/§9）。

**LLM 从不写 SQL**——它输出的是这里的结构化 DSL，编译是我们的事。所以「LLM 输出里夹 SQL 片段」
这条攻击面不存在。进 SQL 的字符串只有两类：标识符一律过 `_q()`，字面量一律 `?` 绑定参数；
聚合名/算子/日期单位全部来自本文件的闭式字典，没有任何一处是拿输入拼出来的。

**唯一的例外是分桶的档名**（A4 的 `dimension.bin.labels`，见 `_bin_sql`）：它是给人看的字
（要走 i18n），所以它必须出现在 SQL 里当 `CASE` 的返回值，而 `SELECT` 那一串没有参数通道
（参数是 `filters` 那一侧的东西）。所以那里走 `_lit()`——**只此一处**，加新的字面量之前先看
`_lit` 上面那段。

度量表达式也不以字符串形式存在（见 semantic.py）——`{"agg": ..., "column": ...}`、`{"ratio": [...]}`、
`{"sub": [...]}`、`{"add": [...]}`、`{"mul": [...]}` 与 `{"pct": ...}` 都是结构化的，所以这里不需要
表达式解析器，也就没有「解析漏一个 case 就进 SQL」。
"""
import math

from office_service.datasets import (
    MAX_ROW_LIMIT, _dataset_lock, _err, _existing_dataset, _jsonable, _q, ensure_model,
)
# 跨源关联（`dataSources[].join`，设计见 §4 的 A1）。这一层只在 `dataset_query` 上用得到，
# 但导入放顶层：`report_join` 只依赖 `datasets` 与 `semantic`，不成环。
from office_service.report_join import apply_join
from office_service import semantic
from office_service.semantic import is_date_like

try:
    import duckdb
except Exception:  # noqa: BLE001
    duckdb = None

# 分组维度与排序键**都不设上限**：写几个是用户的判断，不是引擎的权限。要防的是结果的大小而不是
# 写法——物化数据的行数与字节各有闸（`report_cube.MAX_CUBE_ROWS` / `MAX_CUBE_TOTAL_BYTES`），
# 那两道拦的是「算出来太大」，维度写得多只是让它更容易撞上；排序更便宜，它只改次序、不改数字。
MAX_QUERY_MEASURES = 20
MAX_FILTERS = 20
MAX_IN_VALUES = 1000
DEFAULT_LIMIT = 100

_AGGS = {"sum", "avg", "min", "max", "count", "count_distinct"}
_NUMERIC_AGGS = {"sum", "avg"}                 # 只对数值列成立
_NUMERIC_TYPES = ("number", "currency", "percentage")
_ORDERED_AGGS = {"sum", "avg", "min", "max"}   # 必须带列
_CMP_OPS = {"=": "=", "!=": "<>", ">": ">", ">=": ">=", "<": "<", "<=": "<="}
_RANGE_OPS = {">", ">=", "<", "<="}            # 只对数值/日期成立
_LIKE_OPS = {"contains": "%{}%", "starts_with": "{}%", "ends_with": "%{}"}
_NULL_OPS = {"is_null": "IS NULL", "is_not_null": "IS NOT NULL"}
_TRANSFORM_UNITS = {"month", "year", "quarter", "week", "day"}
# 分桶（A4）：桶数上限。多了在图上认不出来（一屏放不下 20 档），而它比的是「明显写错了」的
# 量级——真正的分档需求是个位数。`edges` 比桶数少一个（n 个分界点 → n+1 个桶）。
MAX_BINS = 20
# 算式嵌套上限（A4）：数的是**展开之后的整棵树**（`ref` 展开也各算一层）。取 8 而不是计划稿
# 里那个 5：一个普通的语义定义（「毛利率 = (收入−成本)/收入」再引用两个语义指标）本身就要
# 3–4 层，5 会把存量数据集里常见的写法挡在门外；8 与 `report_cube._decompose`、`_pct_bad` 那
# 两处**既有的同类守卫**同一个数——两边对「太深」的判据得一样，不然同一份定义在 cube 那条路
# 与直查那条路上会得到不同的答案。
MAX_EXPR_DEPTH = 8
_DATE_HINT = ("number", "date")                # 大小比较允许的类型
# 日期一律截到**天**：`CAST(col AS DATE)` 与 `CAST(? AS DATE)` 用的是同一个类型名，
# 两边的截法必须一致（`report_cube._in_date_range` 那条字符串镜像就是按这个写的）。
_DATE_SQL = "DATE"


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------

def _err_at(path: str, code: str, msg: str, **extra) -> dict:
    return {"path": path, "code": code, "message": msg, **extra}


def _lit(s) -> str:
    """把一段**用户写的文本**安全地放进 SQL 当字符串字面量（单引号翻倍）。

    **全仓只有分桶的档名走这里**（`_bin_sql`）。别的地方进 SQL 的字符串要么是标识符（关在
    `_q()` 的双引号里）、要么走 `?` 绑定参数——那些通道都在，没必要绕开。这里绕不开是因为
    档名要当 `CASE` 的**返回值**：`SELECT` 那一串从头到尾没有参数通道（参数是 `filters`
    那一侧的东西），而档名又必须出现在结果里（cube 的 grain 存的就是它，读者按它分组）。

    单引号翻倍是 SQL 标准的转义（DuckDB 认），反斜杠在 DuckDB 的字符串字面量里**不是**转义符，
    所以不必再处理它。**换一处用它之前先想清楚那一处的文本是不是也能走到这里**——这条路一旦
    多开几个口子，「进 SQL 的字符串只有标识符与绑定参数」这条纪律就名存实亡了。
    """
    return "'" + str(s).replace("'", "''") + "'"


def _like_param(op: str, value) -> str:
    """语义化的包含/前缀/后缀 → LIKE 模式。`%` `_` `\\` 由我们转义，LLM 永远不碰通配符。"""
    esc = str(value).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return _LIKE_OPS[op].format(esc)


def _sheet_columns(profile_sheet: dict) -> dict:
    return {c.get("name"): c for c in profile_sheet.get("columns") or []}


def resolve_sheet(sheet_name, model: dict, profile: dict):
    """→ `(sheet_model, sheet_name, phys)`，取不到时 `(None, None, 错误)`。

    「不带 sheet 的 query 打在哪张表上」这条规则只此一处：`plan` 与 `report_cube` 都要用它
    （cube 得知道某个组件到底落在哪张表，才谈得上把它们并成一张）。两处若各写一遍，
    「第一张有数据的表」这条就会在一边悄悄变成「第一张表」。
    """
    sheets = (model or {}).get("sheets") or []
    if not sheets:
        return None, None, _err_at("sheet", "UNKNOWN_SHEET", "这个数据集里没有可查询的表")
    if sheet_name is None:
        sheet_model = next((s for s in sheets if (s.get("rowCount") or 0) > 0), sheets[0])
    else:
        sheet_model = next((s for s in sheets if s.get("name") == sheet_name), None)
        if not sheet_model:
            return None, None, _err_at("sheet", "UNKNOWN_SHEET", f"没有 sheet「{sheet_name}」",
                                       available=[s.get("name") for s in sheets])
    name = sheet_model.get("name")
    profile_sheets = {s.get("name"): s for s in (profile or {}).get("sheets") or []}
    return sheet_model, name, _sheet_columns(profile_sheets.get(name) or {})


def for_source(model: dict | None, profile: dict | None, sheet: str | None):
    """→ 收窄到**一张表**的 `(model, profile)`：`sheet` 为空就原样返回，那张表不在就是 `(None, None)`。

    「一份源 = 一张表」在语义层里的落点。每张 sheet 各带自己的 `dimensions`/`measures`
    （见 `semantic.build`），所以把 `sheets` 收窄成一张之后，`plan` / `build_cube` / `_reconcile`
    三个调用点**一个字都不用改**就变成「按源正确」。

    `datasetId` 原样留着：`plan` 会校验 model 与 profile 的它相等，换掉等于自断这条路。

    `sheet` 为空时**原样返回整份模型**——不是「收窄成第一张有数据的表」。存量文档里是
    `query.sheet` 说了算，收窄会让它当场变成 UNKNOWN_SHEET（打开就坏）。

    找不到那张表时给 `(None, None)` 而不是「整份模型」：那种情况下的静默回落是**查错表**，
    而查错表看起来和查对了一模一样。
    """
    if not sheet or not model or not profile:
        return model, profile
    sheets = [s for s in model.get("sheets") or [] if s.get("name") == sheet]
    psheets = [s for s in profile.get("sheets") or [] if s.get("name") == sheet]
    if not sheets or not psheets:
        return None, None
    return {**model, "sheets": sheets}, {**profile, "sheets": psheets}


# ---------------------------------------------------------------------------
# 字段解析：语义名优先，物理列名兜底
# ---------------------------------------------------------------------------

def _resolve(name, sheet_model: dict, phys: dict):
    """→ ("dimension", dim) | ("column", profile_col) | ("measure", measure) | None

    **物理列排在指标前面**（2026-10-17）。新模型的指标名逐字就是表头，同一个名字必然同时
    出现在 `phys` 与 `measures` 里；而这里只有「取分组维度 / 过滤字段」两个调用点——两处都
    要的是列。若指标先命中，`dimensions:['订单号']`（订单号恰好也是 count_distinct 指标）
    会被判成 `MEASURE_IN_FILTER`，等于把「任何物理列都能分组」这条老规矩废掉。
    只在**真没有这一列**（老模型的 `销售金额合计`、`记录数`）时才落到指标那一档。"""
    for d in sheet_model.get("dimensions") or []:
        if d.get("name") == name:
            return "dimension", d
    if name in phys:
        return "column", phys[name]
    for m in sheet_model.get("measures") or []:
        if m.get("name") == name:
            return "measure", m
    return None


def _date_cast(col_sql: str, src: dict) -> str:
    """日期列 → 截到「天」的表达式。文本日期走 `TRY_CAST`：转不出来的行归 NULL，不让整条查询挂掉。"""
    fn = "CAST" if src.get("type") == "date" else "TRY_CAST"
    return f"{fn}({col_sql} AS {_DATE_SQL})"


def _dim_sql(dim: dict, phys: dict, errors: list[dict], path: str) -> str | None:
    col = _q(dim["column"])
    unit = dim.get("transform")
    if not unit:
        return col
    if unit not in _TRANSFORM_UNITS:
        errors.append(_err_at(path, "TRANSFORM_NOT_ALLOWED", f"未知的日期变换「{unit}」",
                              allowed=sorted(_TRANSFORM_UNITS)))
        return None
    src = phys.get(dim["column"]) or {}
    if not is_date_like(src):
        errors.append(_err_at(path, "TRANSFORM_NOT_ALLOWED",
                              f"「{dim['column']}」不是日期列，不能按月/年/季分组",
                              fieldType=src.get("type")))
        return None
    if src.get("type") == "date":
        return f"date_trunc('{unit}', {col})"
    return f"date_trunc('{unit}', {_date_cast(col, src)})"


def _bin_sql(spec, column: str, phys: dict, errors: list[dict], path: str) -> str | None:
    """分桶（A4）→ `CASE WHEN col < e0 THEN '第一档' … ELSE '最后一档' END`。

    **在 SQL 里切，不在归并层**：切出来的档名**就是这一列的值**，cube 的 grain 存的是它，
    于是归并、下钻、筛选器、五个渲染面**一个字节都不用改**——A4 里最省的一条。
    （与之相对，同期的 `calc` 是非可加运算，那就得在归并层重算，见 `report_cube`。）

    档名的字面量走 `_lit()`：这是全仓唯一一处把用户文本放进 SQL 的地方，`_lit` 上面那段
    写了为什么绕不开。

    空值（NULL）**留在 NULL**，不塞进任何一档：第一支 `WHEN col IS NULL THEN NULL` 就是为它
    写的。不写这一支的话 SQL 会把 NULL 交给 `ELSE`——也就是**最后一档**，「没有金额的行」
    于是被算进「金额 ≥ 500 的那些」，那是**编一个数**。留着 NULL 反而与别的维度完全一致：
    cube 的 grain 本来就把 NULL 当成一个自己的取值，读者看到的是一个空档名那一组。
    """
    if not isinstance(spec, dict):
        errors.append(_err_at(f"{path}.bin", "BAD_BIN", "bin 要写对象 {edges, labels}",
                              got=type(spec).__name__))
        return None
    edges, labels = spec.get("edges"), spec.get("labels")
    if not isinstance(edges, list) or not edges:
        errors.append(_err_at(f"{path}.bin.edges", "BAD_BIN",
                              "edges 要写至少一个分界点（n 个分界点 → n+1 个桶）", got=edges))
        return None
    for i, e in enumerate(edges):
        # `bool` 是 `int` 的子类：`true` 混进来会变成一个分界点 1，当场拦掉
        if isinstance(e, bool) or not isinstance(e, (int, float)) or not math.isfinite(e):
            errors.append(_err_at(f"{path}.bin.edges[{i}]", "BAD_BIN",
                                  "分界点要是一个数", got=e))
            return None
        if i and e <= edges[i - 1]:
            # 相等 → 一个空桶（那一档永远是 0）；倒序 → 一片值没有归属（落进 `ELSE`，
            # 混进最后一档）。两种都是**画得出来但读不对**的图，所以在这里就拦掉。
            errors.append(_err_at(f"{path}.bin.edges[{i}]", "BAD_BIN",
                                  f"分界点要严格升序（{edges[i - 1]} 后面写了 {e}）", got=e))
            return None
    if not isinstance(labels, list) or len(labels) != len(edges) + 1:
        errors.append(_err_at(f"{path}.bin.labels", "BAD_BIN",
                              f"labels 要写 {len(edges) + 1} 个档名（分界点比档数少一个）",
                              got=len(labels) if isinstance(labels, list) else labels))
        return None
    if len(labels) > MAX_BINS:
        errors.append(_err_at(f"{path}.bin.labels", "TOO_MANY_BINS",
                              f"桶数最多 {MAX_BINS} 档（多了在图上认不出来）",
                              got=len(labels), max=MAX_BINS))
        return None
    for i, s in enumerate(labels):
        if not isinstance(s, str) or not s.strip():
            errors.append(_err_at(f"{path}.bin.labels[{i}]", "BAD_BIN",
                                  "档名要写非空字符串（它是轴上的字，会原样出现在图上）", got=s))
            return None
    src = phys.get(column) or {}
    if not src:
        errors.append(_err_at(path, "UNKNOWN_FIELD", f"没有列「{column}」"))
        return None
    if (src.get("type") or "") not in _NUMERIC_TYPES:
        # 分桶比大小，非数值列比出来的是字符串序——「100 在 9 前面」那种，
        # 画出来是一张顺序莫名其妙的图，而**它看着完全正常**。
        errors.append(_err_at(f"{path}.bin", "BIN_NOT_NUMERIC",
                              f"「{column}」不是数值列，不能分桶", fieldType=src.get("type")))
        return None
    col = _q(column)
    when = "".join(f" WHEN {col} < {e} THEN {_lit(s)}" for e, s in zip(edges, labels))
    return f"CASE WHEN {col} IS NULL THEN NULL{when} ELSE {_lit(labels[-1])} END"


def _dim_ref(entry, errors: list[dict], path: str):
    """维度条目 → `(别名, 查找名)`；认不出来返回 None（错误已进 errors）。

    三种形状都收在这儿：
    - 字符串：语义维度名，或直接的物理列名（原来的形状，一个字没改）；
    - 对象 `{"column":"订单日期","transform":"month"}`：**真实列 + 粒度**。粒度以前只能靠
      「造出来的轴名」（`订单日期月`）表达，而那个名字数据里并不存在（见 `semantic._date_axes`）；
    - 对象 `{"column":"金额","bin":{edges,labels}}`：**真实列 + 分段**（A4）。它与上一个只差
      那个键，所以形状的判据（要 `column`）在这一处是共用的，两件事分开在 `dim_entry_sql`。

    别名就是列名：同一个查询里同一个列只该出现一次（多选控件里也选不出两个同名列），
    所以不需要 `as` 覆盖。
    """
    if isinstance(entry, str):
        return entry, entry
    if not isinstance(entry, dict):
        errors.append(_err_at(path, "BAD_FIELD_SHAPE",
                              "维度要写名字（字符串）或 {column, transform} / {column, bin} 对象"))
        return None
    col = entry.get("column")
    if not isinstance(col, str) or not col:
        errors.append(_err_at(path, "BAD_FIELD_SHAPE", "维度对象要写 column（字符串）"))
        return None
    # 键白名单（与 `data.query` 那一条同款，A4 补）。**写错的键在这里必须报错**：`{"column":"金额",
    # "bins":{…}}`（`bin` 多了一个 s）是一份完全合法的普通维度——编译得过、画得出来、图上只是
    # 「没有分档」，而屏幕上不会有任何变化。三个键之外的一切都归这一条管（`transform` 与 `bin`
    # 之外没有第三种写法，见 `_dim_ref` 的三种形状那段）。
    unknown = sorted(set(entry) - {"column", "transform", "bin"})
    if unknown:
        errors.append(_err_at(f"{path}.{unknown[0]}", "BAD_DIM_KEY",
                              f"维度里认不出「{unknown[0]}」——写错的话屏幕上不会有任何变化",
                              got=unknown, allowed=["bin", "column", "transform"]))
        return None
    return col, col


# ---------------------------------------------------------------------------
# 度量展开（含 ratio 递归与环检测）
# ---------------------------------------------------------------------------

def _agg_sql(agg: str, column: str | None) -> str:
    if agg == "count":
        return f"COUNT({_q(column)})" if column else "COUNT(*)"
    if agg == "count_distinct":
        return f"COUNT(DISTINCT {_q(column)})"
    return f"{agg.upper()}({_q(column)})"


def _binop(expr: dict, key: str, wrap, sheet_model: dict, phys: dict, errors: list[dict], path: str,
           depth: int = 0):
    """二元节点的公共走法：派两个操作数各自展开，再按 `wrap` 合成 SQL 片段。
    `ratio` / `sub` / `add` / `mul` 四个只差最后一层模板，所以走同一条路——加第五个二元节点时
    只加一行。

    `wrap` 是 `(a, b) -> str` 而不是一个格式串：两个节点要套的护栏不一样（除法必须
    `NULLIF` 挡除零，减法反而**不能**套——见下面 `_expand` 里那一支的注释）。"""
    parts = expr.get(key)
    if not isinstance(parts, list) or len(parts) != 2:
        errors.append(_err_at(path, "BAD_FIELD_SHAPE", f"{key} 要求恰好两个操作数"))
        return None
    left = _expand(parts[0], sheet_model, phys, errors, f"{path}.{key}[0]", depth + 1)
    right = _expand(parts[1], sheet_model, phys, errors, f"{path}.{key}[1]", depth + 1)
    if left is None or right is None:
        return None
    return wrap(left, right)


# `pct`（占比）的子树只许**可加**——分母是「这份结果里各分组的值加起来」，只有那个值本身
# 可加时这个和才等于真实总计。avg 在归并树里是 `{div:[sum,count]}`、比值与乘积也是不可加的
# 运算，去重数/min/max 都不可加：`SUM(AVG(x)) OVER ()` 是个没有意义的数，而且**画出来看着
# 完全正常**。`sub` 与 `add` 是可加节点（两个可加量相减/相加仍可加），所以它们不在拒绝名单里。
_PCT_ADDITIVE_AGGS = ("sum", "count")


def _pct_bad(expr, sheet_model: dict, phys: dict, depth: int = 0):
    """`pct` 子树里第一个**不可加**的东西，全都可加时返回 None。

    返回名字而不是 True/False，是为了让错误消息能直接说出该改哪儿（模型一轮就能改完）。
    形状错（`{sub}` 不是二元、`agg` 不认识）**不在这里报**——`_expand` 会报得更准，这里返回
    None 让路，免得同一个毛病报两条。"""
    if depth > 8 or not isinstance(expr, dict):
        return "表达式"           # 太深（多半是自引用）或不成形：分母同样算不出来
    if "ref" in expr:
        ref = expr.get("ref")
        # 与 `_expand` 同一个取法（含老后缀兜底）：两处一个查得到、一个查不到的话，
        # 同一棵 `pct` 子树会被判成「可加」而展开时又报未知指标。
        measure = semantic.measure_entry(sheet_model, phys, ref)
        if not measure:
            return None           # 引用本身错了，`_expand` 报 UNKNOWN_MEASURE
        return _pct_bad(measure.get("expression"), sheet_model, phys, depth + 1)
    for key in ("ratio", "pct", "mul"):
        if key in expr:
            return key
    # `sub` 与 `add` 是**可加节点**（两个可加量相减/相加仍可加），所以它们不在拒绝名单里，
    # 而是往下递归：`{sub:[{ref:'毛利'},{ref:'收入'}]}` 的分母算不算得出来，取决于那两个指标。
    for key in ("sub", "add"):
        if key in expr:
            parts = expr.get(key)
            if not isinstance(parts, list) or len(parts) != 2:
                return None
            for side in parts:
                bad = _pct_bad(side, sheet_model, phys, depth + 1)
                if bad:
                    return bad
            return None
    agg = expr.get("agg")
    if agg is None or agg in _PCT_ADDITIVE_AGGS:
        return None
    return str(agg)


def _expand(expr, sheet_model: dict, phys: dict, errors: list[dict], path: str, depth: int = 0):
    """结构化表达式 → SQL 片段。返回 None 表示已经报了错。

    `depth` 数的是**展开之后的整棵树**（`ref` 展开也各算一层，A4 加的）：那个数才是「这份定义
    会不会把引擎拖垮」的量。`MAX_EXPR_DEPTH` 之前只在 `report_cube._decompose` 那一侧有闸，
    而**自引用的度量在 `_expand` 这一侧会直接栈溢出**（`ref` 递归没有环检测）——`_decompose`
    兜得住 cube 那条路，`dataset_query` 直查那条路兜不住。闸设在这里，两条路一起盖住。"""
    if depth > MAX_EXPR_DEPTH:
        errors.append(_err_at(path, "EXPR_TOO_DEEP",
                              f"算式嵌套太深（超过 {MAX_EXPR_DEPTH} 层；自引用的指标也会走到这里）",
                              max=MAX_EXPR_DEPTH))
        return None
    if not isinstance(expr, dict):
        errors.append(_err_at(path, "BAD_FIELD_SHAPE", "指标表达式必须是对象"))
        return None

    if "ratio" in expr:
        # 除零产出 inf/nan 会一路渗进报表，NULLIF 直接挡在源头。
        return _binop(expr, "ratio", lambda a, b: f"({a} / NULLIF({b}, 0))",
                      sheet_model, phys, errors, path, depth)

    if "sub" in expr:
        # 减法**不套 NULLIF**：除零要挡是因为 inf/nan 会渗进报表，而相减遇到 NULL 得 NULL
        # 正是想要的——缺一边的数就是「算不出来」，不是「等于另一边」。套上 COALESCE 会把
        # 「这行没数据」画成一个 0，那是**编数**。
        return _binop(expr, "sub", lambda a, b: f"({a} - {b})",
                      sheet_model, phys, errors, path, depth)

    if "add" in expr:
        # 加法与减法同一条口径（A4）：不套 `COALESCE(…, 0)`。**空 + 有 = 空**是刻意的——
        # 「这条没有金额」与「这条金额是 0」在报表上必须是两回事，兜成 0 就是把前者写成后者。
        return _binop(expr, "add", lambda a, b: f"({a} + {b})",
                      sheet_model, phys, errors, path, depth)

    if "mul" in expr:
        # 乘法同理。注意 **`0 × NULL` 得 NULL 而不是 0**——这正是要的：NULL 那一边是
        # 「不知道数量」，兜成 0 就把「不知道」写成了「算出来是 0」，而这两件事在报表上
        # 是两回事。（数量那一边**真是 0** 时两边都不是 NULL，算出来自然是 0，不受这条影响。）
        return _binop(expr, "mul", lambda a, b: f"({a} * {b})",
                      sheet_model, phys, errors, path, depth)

    if "pct" in expr:
        # 一元节点（`{pct:T}` 是「T 占总计的比例」），形状与 ratio/sub 不同，所以不走 `_binop`。
        # 窗口函数在**分组之后**求值，所以 `SUM(...) OVER ()` 的分母正是「各分组的值加起来」；
        # 它等于真实总计这一点由 `_pct_bad` 那道可加性闸保证。
        inner = expr.get("pct")
        sql = _expand(inner, sheet_model, phys, errors, f"{path}.pct", depth + 1)
        if sql is None:
            return None
        bad = _pct_bad(inner, sheet_model, phys)
        if bad is not None:
            errors.append(_err_at(f"{path}.pct", "PCT_NOT_ADDITIVE",
                                  f"占比只支持可加的指标（sum / count 及其加减组合），「{bad}」不可加",
                                  got=bad, allowed=["sum", "count", "sub", "add"]))
            return None
        # 值是 **0..1 的小数**（不是百分数）：`numberFormats[].percent` 那面旗子就是按这个口径定的
        # （见 report-format.ts：`percent: true` 时 ×100 再补一个 %），两边不另立规矩。
        return f"({sql} / NULLIF(SUM({sql}) OVER (), 0))"

    if "ref" in expr:
        ref = expr.get("ref")
        measure = semantic.measure_entry(sheet_model, phys, ref)
        if not measure:
            errors.append(_err_at(path, "UNKNOWN_MEASURE", f"没有名为「{ref}」的指标",
                                  available=[m.get("name") for m in
                                             semantic.authored_measures(sheet_model)]))
            return None
        return _expand(measure.get("expression"), sheet_model, phys, errors, f"{path}->{ref}",
                       depth + 1)

    agg = expr.get("agg")
    if agg not in _AGGS:
        errors.append(_err_at(path, "BAD_OPERATOR", f"未知的聚合「{agg}」", allowed=sorted(_AGGS)))
        return None
    column = expr.get("column")
    if agg in _ORDERED_AGGS and not column:
        errors.append(_err_at(path, "BAD_FIELD_SHAPE", f"聚合 {agg} 必须指定 column"))
        return None
    if agg == "count" and not column:
        return _agg_sql(agg, None)
    if agg in _NUMERIC_AGGS or agg == "count_distinct":
        src = phys.get(column)
        if not src:
            errors.append(_err_at(path, "UNKNOWN_FIELD", f"没有列「{column}」",
                                  available=sorted(phys)))
            return None
        if agg in _NUMERIC_AGGS and src.get("type") not in _NUMERIC_TYPES:
            errors.append(_err_at(path, "AGG_NOT_ALLOWED_FOR_TYPE",
                                  f"「{column}」不是数值列，不能 {agg}",
                                  got=agg, field=column, fieldType=src.get("type"),
                                  allowed=["count", "count_distinct"],
                                  hint="文本列只能计数；要按文本分组请放进 dimensions"))
            return None
        return _agg_sql(agg, column)
    # min/max 允许数值与日期
    src = phys.get(column)
    if not src:
        errors.append(_err_at(path, "UNKNOWN_FIELD", f"没有列「{column}」", available=sorted(phys)))
        return None
    return _agg_sql(agg, column)


# ---------------------------------------------------------------------------
# 过滤条件编译（**只有这一处**）
# ---------------------------------------------------------------------------

def filter_term(f, sheet_model: dict, phys: dict, errors: list[dict], path: str):
    """一条过滤条件 → `{col, sql, params, type, op}`；有错返回 None（错误已进 errors）。

    抽出来是因为**过滤的取列规则不能有两份**：`report_cube` 也要把过滤条件编译成 SQL
    （它得问出「这一列允许出现哪些取值」，才能把筛选编译成字典下标集合）。若在那边照抄
    一遍，日期轴那种「分组走 date_trunc、过滤走原列」的坑会在 cube 上再踩一次——而且踩出来的
    是**只在导出时才暴露的数字错**，最难查。
    """
    name, op = f.get("field"), f.get("op")
    found = _resolve(name, sheet_model, phys)
    if not found:
        errors.append(_err_at(path, "UNKNOWN_FIELD", f"没有维度或列「{name}」",
                              available=sorted(phys)))
        return None
    kind, obj = found
    if kind == "measure":
        errors.append(_err_at(path, "MEASURE_IN_FILTER", f"「{name}」是指标，不能过滤",
                              hint="过滤只能用在维度/列上"))
        return None
    ftype = obj.get("type") or "string"
    col_sql = _q(obj["column"]) if kind == "dimension" else _q(name)
    # 语义维度带日期变换（「月份」这类）时，**过滤也必须走那个变换**，否则拿原始日期列去比
    # 一个已经截断到月的值，永远比不中——查询不报错，只是悄悄返回空。分组用它、过滤用它，
    # 两边同一个表达式才谈得上「筛出来的就是分组看到的」。
    # LIKE 那三个算子不在此列：截断后是 TIMESTAMP，`LIKE` 打上去是个 binder error，
    # 与其把「筛不出来」换成「查询失败」，不如让它们照旧打在原始列上。
    if kind == "dimension" and (op in _CMP_OPS or op in ("in", "not_in", "between")):
        transformed = _dim_sql(obj, phys, errors, path)
        if transformed is not None:
            col_sql = transformed
    # 没有日期变换的真实日期列：比较一律按**天**来。这一条同时兜住两件事——
    #   ① 文本存的日期本来根本做不了范围筛选：它的 `ftype` 是 `string`，会被下面那条
    #      `_RANGE_OPS` 闸门拒掉（`OP_TYPE_MISMATCH`），而中文 Excel 导出的日期十有八九是文本；
    #   ② `≤ 2024-03-15` 要**含当天整天**：DuckDB 拿字符串比是把边界 CAST 成当天零点，
    #      当天 08:30 那行会漏掉。截到天之后两边同一条规则（见 `report_cube._in_date_range`，
    #      对账逐例比的就是这个）。
    # LIKE 与 IS NULL 两条路**不在此列**：截到天后 `LIKE` 是个 binder error，而
    # `TRY_CAST` 会把转不出来的文本变成 NULL、凭空多出一批「空值」。
    # 探针（`report_cube` 里那条固定用 `=` 的）走的是同一个集合，所以它探到的 `col`
    # 与范围筛选真正要比的那一列仍然是同一个表达式。
    param_sql = "?"
    if op in _CMP_OPS or op in ("in", "not_in", "between"):
        src = phys.get(obj["column"] if kind == "dimension" else name) or {}
        # 控件类型是个显式声明：`looks_like_date` 认不出 `24/3/5`、`20240305` 这类短/紧写法，
        # 而用户既然在界面上给这一列配了日期控件，就该按日期比——**只对文本列**放这个口子，
        # 数值列上套 `TRY_CAST` 会整列变 NULL。
        forced = f.get("control") in ("date", "dateRange") and src.get("type") == "string"
        if is_date_like(src) or forced:
            # 边界也要截到天，而**列表达式只有不是分组轴时才动**：`订单日期月` 那种轴上
            # `col_sql` 已经是 `date_trunc('month', …)`，再套一层 CAST 会让同一列在 cube 里
            # 被建成两列（组件那一列截断、筛选器这一列再 CAST），存量 cube 的字典跟着变。
            # 所以分组的轴只把边界压到天：`date_trunc('month',col) >= CAST(? AS DATE)`。
            if not (kind == "dimension" and obj.get("transform")):
                col_sql = _date_cast(col_sql, src)
            ftype = "date"
            param_sql = f"CAST(? AS {_DATE_SQL})"

    term = {"col": col_sql, "type": ftype, "op": op, "params": []}
    if op in _NULL_OPS:
        term["sql"] = f"{col_sql} {_NULL_OPS[op]}"
        return term
    if op in _CMP_OPS:
        if "value" not in f:
            errors.append(_err_at(path, "BAD_VALUE_ARITY", f"{op} 需要一个 value"))
            return None
        if op in _RANGE_OPS and ftype not in _DATE_HINT:
            errors.append(_err_at(path, "OP_TYPE_MISMATCH", f"{op} 不能用在 {ftype} 列上",
                                  field=name, fieldType=ftype,
                                  allowed=["=", "!=", "in", "not_in", "contains", "starts_with", "ends_with"]))
            return None
        term["sql"] = f"{col_sql} {_CMP_OPS[op]} {param_sql}"
        term["params"] = [f["value"]]
        return term
    if op in _LIKE_OPS:
        if "value" not in f:
            errors.append(_err_at(path, "BAD_VALUE_ARITY", f"{op} 需要一个 value"))
            return None
        term["sql"] = f"{col_sql} LIKE ? ESCAPE '\\'"
        term["params"] = [_like_param(op, f["value"])]
        return term
    if op in ("in", "not_in"):
        vals = f.get("value")
        if not isinstance(vals, list) or not vals:
            errors.append(_err_at(path, "BAD_VALUE_ARITY", f"{op} 需要一个非空数组"))
            return None
        if len(vals) > MAX_IN_VALUES:
            errors.append(_err_at(path, "BAD_VALUE_ARITY", f"{op} 最多 {MAX_IN_VALUES} 个值",
                                  got=len(vals)))
            return None
        marks = ", ".join([param_sql] * len(vals))
        term["sql"] = f"{col_sql} {'IN' if op == 'in' else 'NOT IN'} ({marks})"
        term["params"] = list(vals)
        return term
    if op == "between":
        vals = f.get("value")
        if not isinstance(vals, list) or len(vals) != 2:
            errors.append(_err_at(path, "BAD_VALUE_ARITY", "between 需要恰好两个值（下限、上限）"))
            return None
        if ftype not in _DATE_HINT:
            errors.append(_err_at(path, "OP_TYPE_MISMATCH", f"between 不能用在 {ftype} 列上",
                                  field=name, fieldType=ftype))
            return None
        term["sql"] = f"{col_sql} BETWEEN {param_sql} AND {param_sql}"
        term["params"] = list(vals)
        return term
    errors.append(_err_at(path, "BAD_OPERATOR", f"未知的过滤算子「{op}」",
                          allowed=sorted(_CMP_OPS) + sorted(_LIKE_OPS) + sorted(_NULL_OPS)
                          + ["in", "not_in", "between"]))
    return None


# ---------------------------------------------------------------------------
# 主体
# ---------------------------------------------------------------------------

def dim_entry_sql(entry, sheet_model: dict, phys: dict, errors: list[dict], path: str):
    """一个维度条目 → `(别名, sql, 列类型, 能不能当日期用)`；解析不了返回 None（错误已进 errors）。

    `plan()` 与 `report_cube` 都走这一处。**分组取列只能有一份规则**——两边各写一遍的话，
    cube 生成与查询编译会分叉，而且只在导出的时候暴露成错数，最难查（`filter_term` 那条
    注释讲的是同一件事）。

    列类型是给 cube 的行轴用的（`grain.add`），语义维度取的是**物理列**的类型——
    日期轴的 `type` 在语义层被写死成 `"date"`，连文本日期列也一样。

    第 4 项（T9 加）只有 KPI 的迷你趋势在用：那一支要的是**一条日期轴**。判据直接用
    `semantic.is_date_like`（**看值不看列名**）——与 `_dim_sql` 判「这列能不能套 date_trunc」、
    与画像判「该不该给日期控件」是同一处。消费方若拿第 3 项（物理列类型）去近似，
    中文 Excel 导出那种**文本日期列**会被误判成非日期，而它们在真实数据里是常态。
    带 `transform` 的条目一定是日期（`_dim_sql` 已经用同一条判据拦过非日期列），
    所以这一项对它们恒真，不必再判一次。

    **第三种形状是分桶**（A4 的 `{column, bin:{edges, labels}}`）：它与 `transform` 抢同一个
    位置（都是「这个轴上的值不是列里那个值」），所以两条路就在这一处分开——分桶那一支见
    `_bin_sql`，它产出的仍是「一列值」，下游同样不必知道有这回事。"""

    ref = _dim_ref(entry, errors, path)
    if ref is None:
        return None
    alias, lookup = ref
    found = _resolve(lookup, sheet_model, phys)
    if not found:
        errors.append(_err_at(path, "UNKNOWN_FIELD", f"没有维度或列「{lookup}」",
                              available=[d.get("name") for d in
                                         semantic.authored_dimensions(sheet_model)],
                              hint="也可以直接用物理列名"))
        return None
    kind, obj = found
    if kind == "measure":
        errors.append(_err_at(path, "MEASURE_IN_FILTER", f"「{lookup}」是指标，不能当分组维度",
                              hint="要按它排序用 sort；要过滤聚合值本阶段不支持"))
        return None
    # 粒度有**两个**来源，都要收：对象形状写在自己的 `transform` 上
    # （`{"column":"订单日期","transform":"month"}`）；字符串形状写的是语义维度名，
    # 粒度在那个维度对象里（存量的 `订单日期月`）。只认前者的话，「按月」会**静默**退成
    # 按原值分组——数字变了、不报错，最难查。
    #
    # 变换合不合法交给 `_dim_sql` 判（`TRANSFORM_NOT_ALLOWED`），不在这儿再抄一份判据。
    transform = entry.get("transform") if isinstance(entry, dict) else None
    if transform is None and kind == "dimension":
        transform = obj.get("transform")
    column = obj["column"] if kind == "dimension" else lookup
    bin_spec = entry.get("bin") if isinstance(entry, dict) else None
    if bin_spec is not None:
        # `bin` 与 `transform` 是同一个位置上的两件事（**换分段**与换粒度），同时写没有意义：
        # 分桶的 `CASE` 里比的是原列的数值，套不上 `date_trunc`；而日期列本来也不该分桶。
        if transform is not None:
            errors.append(_err_at(path, "BIN_WITH_TRANSFORM",
                                  "同一个维度不能既分桶又按月/年分组（分桶比的是原列的数值）",
                                  hint="两个只能留一个"))
            return None
        sql = _bin_sql(bin_spec, column, phys, errors, path)
        if sql is None:
            return None
        # 别名照旧是那一个列名（与 `transform` 那一支同一条规矩，见 `_dim_ref`）：档名是字符串，
        # 所以列类型就是字符串；能分桶的列一定是数值列，第 4 项（能不能当日期用）恒假。
        return alias, sql, "string", False
    dim = {"column": column}
    if transform is not None:
        dim["transform"] = transform
    sql = _dim_sql(dim, phys, errors, path)
    if sql is None:
        return None
    src = phys.get(column) or {}
    return alias, sql, (src.get("type") or "string"), is_date_like(src)


def plan(query, model: dict, profile: dict):
    """校验 + 编译。有错就一次报全（每条带 JSON 指针），好让 LLM 一轮改完。"""
    errors: list[dict] = []
    if not isinstance(query, dict):
        return {"errors": [_err_at("query", "BAD_FIELD_SHAPE", "query 必须是对象")]}
    if (model or {}).get("datasetId") and (profile or {}).get("datasetId") \
            and model["datasetId"] != profile["datasetId"]:
        return {"errors": [_err_at("query", "UNKNOWN_DATASET", "语义模型与画像不是同一个数据集")]}

    sheet_model, sheet_name, phys = resolve_sheet(query.get("sheet"), model, profile)
    if sheet_model is None:
        return {"errors": [phys]}

    # --- 形态 ---
    #
    # `mode:'detail'`（T5 明细表）：**不聚合**，`dimensions` 改读作「要哪几列」的列清单。
    # 只认这一个值——多一个取值就是多一套下游要照着判的语义，而今天没有第二个。
    mode = query.get("mode")
    detail = mode == "detail"
    if mode is not None and not detail:
        errors.append(_err_at("mode", "BAD_QUERY_MODE", f"mode 只认 'detail'，收到「{mode}」"))

    # --- 维度 ---
    raw_dims = query.get("dimensions") or []
    if not isinstance(raw_dims, list):
        return {"errors": [_err_at("dimensions", "BAD_FIELD_SHAPE", "dimensions 必须是数组")]}
    select: list[tuple[str, str, str]] = []   # (alias, sql, role)
    #: 输出列里**哪些是日期列**（按别名）。判据就是 `dim_entry_sql` 的第 4 项
    #: （`semantic.is_date_like`，看值不看列名），**不在别处再判一遍**：报表的日期格式
    #: （`component.dateFormats`）要拿它当闸，而「界面上给得出日期格式、保存时被拒」正是
    #: 两处判据漂掉的样子。只收为真的那些（缺省不写），所以没有日期列的查询逐字节不变。
    date_like: set[str] = set()
    for i, entry in enumerate(raw_dims):
        got = dim_entry_sql(entry, sheet_model, phys, errors, f"dimensions[{i}]")
        if got is not None:
            # 明细里数值列报 `measure`。这一处看着像笔误——明细没有聚合，哪来的 measure？——但
            # `role` 在下游是**「这一列是数字」**这一个判据：六个渲染面拿它定对齐（数值右对齐），
            # 数字格式与条件格式的候选择也是它（面板的 `outputMeasureColumns`、
            # `report_schema` 那两处 `FORMAT_COL_NOT_MEASURE`）。整批报 `dimension` 的话，
            # 一张订单明细的金额列会左对齐、连小数位都设不了——而那在屏幕上只是「看着有点别扭」
            # 的表，没人会怀疑是 role 报错了。汇总模式里 `measure` 另有「聚合过」的含义，
            # 两者的交集就是「数值列」，各取所需。
            role = "measure" if detail and got[2] == "number" else "dimension"
            if got[3]:
                date_like.add(got[0])
            select.append((got[0], got[1], role))

    # --- 度量 ---
    raw_measures = query.get("measures") or []
    if not isinstance(raw_measures, list):
        return {"errors": [_err_at("measures", "BAD_FIELD_SHAPE", "measures 必须是数组")]}
    if detail and raw_measures:
        # **硬拒，不静默忽略**：`SUM(金额)` 配一列原始行，表头写着「合计」底下的却是逐行数——
        # 那种错要等用户拿计算器对一遍才会暴露。明细表要哪几列，写进 `dimensions`。
        errors.append(_err_at("measures", "DETAIL_HAS_MEASURES",
                              f"明细表不能有指标（收到 {len(raw_measures)} 个）",
                              hint="明细出的是原始行；要哪几列就把列名写进 dimensions"))
        raw_measures = []
    if len(raw_measures) > MAX_QUERY_MEASURES:
        errors.append(_err_at("measures", "TOO_MANY_MEASURES",
                              f"指标最多 {MAX_QUERY_MEASURES} 个", got=len(raw_measures)))
    for i, item in enumerate(raw_measures[:MAX_QUERY_MEASURES]):
        path = f"measures[{i}]"
        if isinstance(item, str):
            # **精确匹配优先，老后缀兜底**（`semantic.measure_entry`）：新模型的指标名
            # 逐字就是表头；2026-10-17 之前落盘的定义里还写着 `销售金额合计` / `记录数`。
            measure = semantic.measure_entry(sheet_model, phys, item)
            if not measure:
                errors.append(_err_at(path, "UNKNOWN_MEASURE", f"没有名为「{item}」的指标",
                                      available=[m.get("name") for m in
                                                 semantic.authored_measures(sheet_model)]))
                continue
            sql = _expand(measure.get("expression"), sheet_model, phys, errors, path)
            if sql:
                select.append((item, sql, "measure"))
            continue
        if isinstance(item, dict):
            alias = item.get("alias")
            if alias is not None and not isinstance(alias, str):
                errors.append(_err_at(path, "BAD_FIELD_SHAPE", "alias 必须是字符串"))
                continue
            sql = _expand(item, sheet_model, phys, errors, path)
            if sql:
                select.append((alias or _default_alias(item, len(select)), sql, "measure"))
            continue
        errors.append(_err_at(path, "BAD_FIELD_SHAPE", "指标要写名字（字符串）或 {agg, column}"))

    if not select:
        errors.append(_err_at("query", "EMPTY_SELECTION",
                              "至少要选一个维度或指标", hint="例如 dimensions:[地区] measures:[销售金额]"))

    aliases = [a for a, _, _ in select]
    dupes = {a for a in aliases if aliases.count(a) > 1}
    if dupes:
        errors.append(_err_at("query", "BAD_FIELD_SHAPE", f"输出列名重复：{'、'.join(sorted(dupes))}",
                              hint="内联指标用 alias 给个不同的名字"))
    pos = {a: i + 1 for i, a in enumerate(aliases)}   # ORDER BY 用位置，别名与聚合都能排

    # --- 过滤 ---
    params: list = []
    where: list[str] = []
    raw_filters = query.get("filters") or []
    if not isinstance(raw_filters, list):
        return {"errors": [_err_at("filters", "BAD_FIELD_SHAPE", "filters 必须是数组")]}
    if len(raw_filters) > MAX_FILTERS:
        errors.append(_err_at("filters", "TOO_MANY_MEASURES", f"过滤条件最多 {MAX_FILTERS} 条",
                              got=len(raw_filters)))
    for i, f in enumerate(raw_filters[:MAX_FILTERS]):
        path = f"filters[{i}]"
        if not isinstance(f, dict):
            errors.append(_err_at(path, "BAD_FIELD_SHAPE", "过滤条件必须是对象"))
            continue
        term = filter_term(f, sheet_model, phys, errors, path)
        if term is None:
            continue
        where.append(term["sql"])
        params.extend(term["params"])

    # --- 排序 / 上限 ---
    order: list[str] = []
    sorted_fields: set[str] = set()
    raw_sorts = query.get("sort") or []
    if not isinstance(raw_sorts, list):
        return {"errors": [_err_at("sort", "BAD_FIELD_SHAPE", "sort 必须是数组")]}
    for i, s in enumerate(raw_sorts):
        path = f"sort[{i}]"
        if not isinstance(s, dict):
            errors.append(_err_at(path, "BAD_FIELD_SHAPE", "排序项必须是对象"))
            continue
        field, direction = s.get("field"), (s.get("direction") or "asc")
        if field not in pos:
            errors.append(_err_at(path, "UNKNOWN_FIELD", f"排序字段「{field}」不在输出列里",
                                  available=aliases, hint="只能按已选中的维度/指标排序"))
            continue
        if direction not in ("asc", "desc"):
            errors.append(_err_at(path, "BAD_OPERATOR", f"排序方向只能是 asc/desc，收到「{direction}」"))
            continue
        order.append(f"{pos[field]} {direction.upper()}")
        sorted_fields.add(field)

    limit = query.get("limit", DEFAULT_LIMIT)
    if isinstance(limit, bool) or not isinstance(limit, int) or not (1 <= limit <= MAX_ROW_LIMIT):
        errors.append(_err_at("limit", "LIMIT_RANGE", f"limit 要在 1..{MAX_ROW_LIMIT} 之间，收到「{limit}」"))
        limit = None

    if errors:
        return {"errors": errors}

    # DuckDB 对同分行之间的次序不作保证——不补全序的话，同一查询两次可能给出不同的行序，
    # 而用户在报表里看到的数字必须是可复现的。没给 sort 就默认「第一个度量降序」。
    # **明细不走这一档**：那里给 `measure` 的只是数值列（见上面 role 那段），拿它当「头一个指标」
    # 排下去等于悄悄换了一个默认序（金额降序而不是订单号升序）——同一份定义两次导出仍是同一个
    # 行序，错得不明显。明细落到下面那句「按所有输出列升序」，它同样是全序（除了逐列都相同的
    # 那些行，那些行本来就分不出来），而 `LIMIT` 要的正是这个。
    if not order and not detail:
        first_measure = next((i + 1 for i, (_, _, role) in enumerate(select) if role == "measure"), None)
        if first_measure:
            order.append(f"{first_measure} DESC")
            sorted_fields.add(aliases[first_measure - 1])
    order.extend(f"{pos[a]} ASC" for a in aliases if a not in sorted_fields)

    dim_count = sum(1 for _, _, role in select if role == "dimension")
    sql = "SELECT " + ", ".join(f"{expr} AS {_q(alias)}" for alias, expr, _ in select)
    sql += f" FROM {_q(sheet_model['tableName'])}"
    if where:
        sql += " WHERE " + " AND ".join(where)
    # 明细**不分组**：分组会把「选中的这几列上一个值都相同」的行并成一行，而明细表要的正是
    # 「库里有多少行就出多少行」。没有度量时分组本就没有聚合可言，那一步只剩下去重这一个副作用
    # ——用户看到的是「明细只有 80 行，可订单有 100 条」。
    if dim_count and not detail:
        sql += " GROUP BY " + ", ".join(str(i) for i in range(1, dim_count + 1))
    if order:
        sql += " ORDER BY " + ", ".join(order)
    sql += " LIMIT ?"
    params.append(limit)

    return {"sql": sql, "params": params, "limit": limit, "sheet": sheet_name,
            # `dateLike` **只在为真时写**（缺省不写）：面板据此只给日期列摆日期格式，
            # `report_schema._validate_date_formats` 据此判 `FORMAT_COL_NOT_DATE`，两处同一把尺子。
            "columns": [{**{"name": a, "role": r}, **({"dateLike": True} if a in date_like else {})}
                        for a, _, r in select]}


def _default_alias(item: dict, idx: int) -> str:
    """内联度量没给 alias 时的兜底名。仅用于展示，不参与任何 SQL 拼接。"""
    if item.get("agg"):
        return f"{item['agg']}({item.get('column') or '*'})"
    return f"col{idx + 1}"


# ---------------------------------------------------------------------------
# dataset-query
# ---------------------------------------------------------------------------

def dataset_query(req: dict) -> dict:
    """Query DSL → SQL → 行。不给 `join` 时**逐字节是加关联之前那条路**（收窄那一步都不做）。

    给了 `join` = 「这份源带关联」（一条，或一条链——数组按顺序接，归一在 `report_join.joins_of`）：
    按主表（`query.sheet`；没写就按 `resolve_sheet` 那条规则取第一张有数据的表）收窄 → 造一次
    临时视图 → 拿关联之后的模型去 `plan`。三处调用点里这一处管**设计器里卡片的那次预览取数**
    ——漏了它就是「屏幕上未关联、导出件已关联」这个孪生形态。"""
    if duckdb is None:
        return _err("DUCKDB_MISSING", "bundled python 里没有 duckdb，需重建运行时（见 setup-windows-runtime.mjs）")

    pre = _existing_dataset(req)
    if isinstance(pre, dict):
        return pre
    project_id, dataset_id, ddir = pre

    profile, model = ensure_model(project_id, dataset_id, ddir)
    if profile is None or model is None:
        return _err("PROFILE_MISSING", "画像生成失败，无法查询")

    query = req.get("query")
    join = req.get("join")
    with _dataset_lock(f"{project_id}/{dataset_id}"):
        con = duckdb.connect(str(ddir / "data.duckdb"), read_only=True)
        try:
            if join is not None:
                sheet = (query or {}).get("sheet") if isinstance(query, dict) else None
                # 没点名主表时按**与 `plan` 同一条规则**补上（`resolve_sheet`：第一张有数据的表）。
                # 关联必须先定下「左边是哪张表」才能开始，而设计器预览那条路上的 query 常常不带
                # `sheet`（单表数据集本来就不必带）——在这里补，比让 apply_join 报一句「要写明主表」
                # 有用得多：作者根本没地方写这个字段。
                _, sheet, sheet_err = resolve_sheet(sheet or None, model, profile)
                if sheet is None:
                    return sheet_err
                sub_model, sub_profile = for_source(model, profile, sheet)
                if sub_model is None:
                    return _err("UNKNOWN_SHEET", f"数据集里没有 sheet「{sheet}」")
                joined = apply_join(con, project_id, ddir,
                                    {"id": "query", "datasetId": dataset_id,
                                     "sheet": sheet, "join": join},
                                    sub_model, sub_profile)
                if isinstance(joined, dict):
                    return joined
                model, profile = joined
            planned = plan(query, model, profile)
            if "errors" in planned:
                n = len(planned["errors"])
                return {"ok": False, "category": "QUERY_INVALID", "errors": planned["errors"],
                        "datasetId": dataset_id,
                        "message": f"查询有 {n} 处需要修正",
                        "markdown": "**查询有误**：\n" + "\n".join(
                            f"- `{e['path']}` {e['message']}" for e in planned["errors"])}
            cur = con.execute(planned["sql"], planned["params"])
            rows = [[_jsonable(v) for v in r] for r in cur.fetchall()]
        except Exception as e:  # noqa: BLE001
            return _err("QUERY_FAILED", f"查询执行失败: {e}")
        finally:
            con.close()

    return {"ok": True, "datasetId": dataset_id, "columns": planned["columns"], "rows": rows,
            "rowCount": len(rows), "limit": planned["limit"], "sheet": planned["sheet"],
            "sql": planned["sql"]}
