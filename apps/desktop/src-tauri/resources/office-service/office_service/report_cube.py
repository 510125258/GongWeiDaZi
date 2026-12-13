# -*- coding: utf-8 -*-
"""报表的物化数据（`<名>.dataset`）：把整张报表的取数需求预聚合成一张 cube。

**为什么不留到导出时现算**：导出的 HTML 是发给别人的死文件，里面没有查询引擎——今天的导出
除了 echarts/alpine 那几段脚本，就只剩一份**算好的结果**。要让别人打开后还能拨筛选器，
数据就必须在保存时算完、内嵌进去。所以这一份 cube 同时是「保存后重新打开时的取数来源」与
「导出内嵌的那块数据」：两条路同一份字节，导出的数字与设计器里看到的才对得上。

**SQL 一律从 `query_dsl` import**（`_q` / `_dim_sql` / `_agg_sql` / `filter_term` / `plan`），
这里不写第二套编译。两套实现必然漂移，而漂移的表现是「设计器一个数、导出一个数」——
最贵的那类 bug，因为两边各自看都像对的。

cube 的关键在于**度量存的是分解形式，不是聚合结果**：

    聚合            存什么                归并
    sum             sum                   相加
    count           count                 相加
    min / max       min / max             取 min / 取 max
    avg             sum + count           分别相加后相除
    ratio           分子、分母各自分解      分别归并后相除
    sub             左右各自分解           分别归并后相减
    count_distinct  归并不了 ❌            → 见下

`pct`（占比）是唯一一个**要看全部分组**的节点：它的分母是「同一份可见行、不分组的那个和」，
所以 `reduce_component` 会给它另外维护一个根累加器（只在真的用到时才建）。它只许套在**可加**
子树上——不可加的话那个「和」不是任何有意义的数（见 `query_dsl._pct_bad`）。

`count_distinct` 是唯一的例外：几个分组的去重数**相加没有意义**。做法是把那一列加进 grain，
让它退化成「这个分组里出现过哪些字典下标」——精确，代价是 cube 行数往明细涨，
撞上 `MAX_CUBE_ROWS` 就如实报出来（见 `_skip`）。

保存时还会做一次**对账**：拿 runtime 的归并结果与直接跑一遍 DSL 的结果逐行比，不一致就拒绝
保存。预览走 DuckDB、导出走 cube 是两条路，对账就是它们的接缝。
"""
import base64
import calendar
import gzip
import hashlib
import json
import math
import re
import struct

from office_service.datasets import (
    _dataset_lock, _err, _existing_dataset, _jsonable, _q, ensure_model,
)
from office_service.query_dsl import (
    MAX_FILTERS, MAX_QUERY_MEASURES, _NUMERIC_TYPES,
    _err_at, dim_entry_sql, filter_term, for_source, plan, resolve_sheet,
)
# 指标名的取法**只此一处**（`semantic.measure_entry`）：新模型的名字就是表头，老定义里
# 还写着 `销售金额合计` 这类后缀名，两边都要解得开。
from office_service import semantic
# 跨源关联（`dataSources[].join`，设计见 §4 的 A1）：关联的结果是这份源**当场**变成的一张
# 临时视图，建在这里、这条连接上，cube 的 SQL 才读得到它。
from office_service.report_join import apply_join
# 「这个名字在这份源里解析得出来吗」只认 `report_schema` 那一份判断（它探的就是 `plan`）——
# 按源切分筛选器时要用，而两处各写一套的话，同一条筛选器会在这里算命中、在那里算落空。
# `_filter_field_resolves` 是它**按控件类型分岔之后**的那一个入口（`number` 那一档问的是指标，
# 不是维度）：切分那一趟必须走它，否则指标筛选器在多源报表里一份源都吃不到。
# `_normalize_drill` 同理，但更要紧：**它是阶梯的真源**（`levels` 只是派生视图，§2 第 4 条）。
from office_service.report_schema import (
    _fields_resolve, _filter_field_resolves, _is_tail, _normalize_drill,
)

try:
    import duckdb
except Exception:  # noqa: BLE001
    duckdb = None

CUBE_VERSION = 1

# cube 的行数上限。它不是「性能阈值」而是**体积阈值**：cube 要原样内嵌进导出的 HTML，
# 100 万行 × 每行几十字节 → gzip 后约 19MB（2026-09-22 用户明确要这个量级，认了产物变大）。
# 超了不截断——截断出来的数字是错的，而且看不出来。
MAX_CUBE_ROWS = 1_000_000

# 多源之后，约束对象从「一份」变成「全部加起来」——内嵌进 HTML 的是总和。同样不截断。
# 老值 4 MiB 是实测来的（三份真实报表合计 2.6 MiB，留一倍余量）；2026-09-22 用户把行数抬到
# 100 万，这一道**必须跟着抬**——单份 100 万行约 19MB，不抬，行数那道闸就等于没改（先撞的是
# 这里）。真撑不下时先调它；MAX_CUBE_ROWS 管的是「单份还能不能内嵌」，是另一个问题。
MAX_CUBE_TOTAL_BYTES = 32 * 1024 * 1024

# 透视表（A2）列轴取值的上限。**列轴把一个高基数列折出来**（订单号、客户名当列轴）会得到一张
# 几百列的表：屏幕上横向滚不到头，PPTX 那面尤其（python-pptx 摆几百列要几十秒），五个面一起卡死。
#
# 50 是「一屏还看得过来」的量级（一张 A4 横排大约容得下 8–12 列，50 列配几个度量就是读者会
# 拖着看的宽度），不是性能阈值——真正的性能问题是 PPTX，而它在这个数上没有拐点。
#
# **算的是上界**：按 grain 的字典数（= 数据里有多少个取值），而读者当前筛选下真实的列数只会更少。
# 宁可保守：一个维度在**整份数据**里有几百个取值时，那张表在任何筛选下都不成立——作者该换一维
# 或把 pivot 去掉，而不是让某个恰好筛窄了的读者看到一张能用的表、别人看到一张几百列的表。
MAX_PIVOT_COLUMNS = 50

# 链尾步（容器挂在哪一步）的识别**不在这里自己判**：`report_schema._is_tail` 是它唯一的那一处
# 实现（「没有 `to` 的那一步」），import 过来用。这里从前有过一个 `_DETAIL_HOW = "明细"`——随
# 「明细不再是一种 `how`」一起删掉了（§12 第 87 条）。
#
# 这一帧从前还挂着**明细帧**（`columns`/`perGroup` 那套行级明细，带自己的行数/字节预算）。2026-09-23
# 用户拍板「明细不是内置内容」之后，它连同 `_encode_detail` / `_detail_pass` / `decode_detail` 与
# `MAX_DETAIL_ROWS` / `MAX_DETAIL_BYTES` 一起删干净了：链尾那一步的容器里装的现在是**作者自己挂的
# 一份视图**，它走的是普通的视图渲染，不需要物化层多开一趟。

# 归并方式：sum/count 可加，min/max 取极值；`distinct` 是「出现过哪些下标」，
# `minval`/`maxval` 是「字典里最小/最大的那个值」（非数值列上的 min/max，见 _decompose）。
_INDEX_KINDS = ("distinct", "minval", "maxval")   # 不带 float 列，直接读 grain 的字典下标


# ---------------------------------------------------------------------------
# grain：cube 的行轴
# ---------------------------------------------------------------------------

class _Grain:
    """cube 的分组列。**按 SQL 去重**——同一个字段在「分组」和「过滤」两处取的表达式若不同
    （日期轴：分组走 `date_trunc`、`LIKE` 过滤走原列），它们就该是**两列**；键用 SQL 串
    天然把这件事表达对了，用字段名反而会把两列并成一列，然后其中一边悄悄读错。"""

    def __init__(self):
        self.cols: list[dict] = []
        self._by_sql: dict[str, int] = {}

    def add(self, sql: str, name: str, type_: str) -> int:
        i = self._by_sql.get(sql)
        if i is not None:
            return i
        self._by_sql[sql] = len(self.cols)
        self.cols.append({"name": name, "type": type_ or "string", "sql": sql})
        return len(self.cols) - 1


class _Prims:
    """cube 里那些「可以归并的量」。按 (种类, 列) 去重——两个组件都用 `SUM(销售金额)` 时
    只算一次，这是预聚合省下来的那部分。"""

    def __init__(self):
        self.items: list[dict] = []
        self._by_key: dict[tuple, str] = {}

    def get(self, kind: str, key, sql: str | None = None, grain: int | None = None) -> str:
        k = (kind, key)
        pid = self._by_key.get(k)
        if pid is not None:
            return pid
        pid = f"p{len(self.items)}"
        self._by_key[k] = pid
        self.items.append({"id": pid, "kind": kind, "sql": sql, "grain": grain})
        return pid


def _binop_tree(expr: dict, key: str, node: str, sheet_model: dict, phys: dict, prims: _Prims,
                grain: _Grain, errors: list[dict], path: str, depth: int):
    """二元节点的公共走法（与 `query_dsl._binop` 同构：那边出 SQL，这边出归并树）。
    操作数的合法性已经由 `plan()` 里的 `_expand` 判过，这里只管「为了能归并该存成什么」。"""
    parts = expr.get(key)
    if not isinstance(parts, list) or len(parts) != 2:
        errors.append(_err_at(path, "BAD_FIELD_SHAPE", f"{key} 要求恰好两个操作数"))
        return None
    left = _decompose(parts[0], sheet_model, phys, prims, grain, errors, f"{path}.{key}[0]", depth + 1)
    right = _decompose(parts[1], sheet_model, phys, prims, grain, errors, f"{path}.{key}[1]", depth + 1)
    if left is None or right is None:
        return None
    return {node: [left, right]}


def _decompose(expr, sheet_model: dict, phys: dict, prims: _Prims, grain: _Grain,
               errors: list[dict], path: str, depth: int = 0):
    """结构化度量表达式 → 归并树。叶子是原语（`{"prim": "p0"}`），节点是可归并的运算
    （`{"div": [a, b]}` / `{"sub": [a, b]}` / `{"add": [a, b]}` / `{"mul": [a, b]}`）——
    **四个算子都能按任意分组重算**，所以它们是节点而不是预印的数。

    与 `_expand` 是同构的走法——那边出 SQL 片段，这边出可归并的原语。**这不是第二套编译**：
    表达式的合法性已经由 `plan()` 里的 `_expand` 判过一遍，走到这儿的一定是合法输入；
    这里只回答「为了能按任意维度子集归并，它该存成什么」。两边若对同一表达式理解不一致，
    保存时的对账会当场抓住（见 `_reconcile`）。
    """
    if depth > 8:
        # `_expand` 的 ref 递归没有环检测，自引用的度量在那儿会栈溢出。这里先兜住，
        # 免得一个手写的坏报表把整个 sidecar 拖挂。
        errors.append(_err_at(path, "BAD_FIELD_SHAPE", "指标表达式嵌套太深（可能是自引用）"))
        return None
    if not isinstance(expr, dict):
        errors.append(_err_at(path, "BAD_FIELD_SHAPE", "指标表达式必须是对象"))
        return None

    if "ratio" in expr:
        return _binop_tree(expr, "ratio", "div", sheet_model, phys, prims, grain, errors, path, depth)

    if "sub" in expr:
        return _binop_tree(expr, "sub", "sub", sheet_model, phys, prims, grain, errors, path, depth)

    if "add" in expr:
        # 加法**是可加的**（两组各自的和加起来就是合计），本来可以摊平成「把两边的原语并进同一棵
        # 子树」，但照样存成节点：树里少一种形状，`_tree_prims` 与两个 resolve 就少一条分支，
        # 而多存一个节点不要钱（归并时就地相加）。**别为了省这一个节点去加一条特例**。
        return _binop_tree(expr, "add", "add", sheet_model, phys, prims, grain, errors, path, depth)

    if "mul" in expr:
        # 乘法**不可加**（两组的乘积加起来不是合计），所以它必须是归并层的节点：按同一掩码把
        # 左右两边各自归并出来，再相乘。与 `div` 同一条路——这也是「算完冻住」那版做不到的。
        return _binop_tree(expr, "mul", "mul", sheet_model, phys, prims, grain, errors, path, depth)

    if "pct" in expr:
        # 一元节点，形状与二元的不同，所以不走 `_binop_tree`。存成**单元素数组**：归并树的三个
        # 遍历（`_tree_prims` 与两个 resolve）对**所有节点**一视同仁地按「键 → 子树数组」走，
        # 一元节点照这个形状，遍历里就不会多出一条「这个键是单个还是数组」的分支。
        inner = expr.get("pct")
        if not isinstance(inner, dict):
            errors.append(_err_at(f"{path}.pct", "BAD_FIELD_SHAPE", "占比的子树必须是一个指标表达式对象"))
            return None
        sub = _decompose(inner, sheet_model, phys, prims, grain, errors, f"{path}.pct", depth + 1)
        if sub is None:
            return None
        # 可加性（分母算不算得出来）已由 `plan()` 里的 `_expand` 判过——走到这儿的一定可加。
        return {"pct": [sub]}

    if "ref" in expr:
        ref = expr.get("ref")
        measure = semantic.measure_entry(sheet_model, phys, ref)
        if not measure:
            errors.append(_err_at(path, "UNKNOWN_MEASURE", f"没有名为「{ref}」的指标"))
            return None
        return _decompose(measure.get("expression"), sheet_model, phys, prims, grain,
                          errors, f"{path}->{ref}", depth + 1)

    agg, column = expr.get("agg"), expr.get("column")
    ctype = (phys.get(column) or {}).get("type") or "string"
    col_sql = _q(column) if column else None

    if agg == "count" and not column:
        return {"prim": prims.get("count", "*", sql="COUNT(*)")}
    if agg == "sum":
        return {"prim": prims.get("sum", column, sql=f"SUM({col_sql})")}
    if agg == "count":
        return {"prim": prims.get("count", column, sql=f"COUNT({col_sql})")}
    if agg == "avg":
        # AVG 存成 sum+count：两者都可加，相除即还原；NULL 的处理也与 AVG 一致（都跳过）。
        return {"div": [
            {"prim": prims.get("sum", column, sql=f"SUM({col_sql})")},
            {"prim": prims.get("count", column, sql=f"COUNT({col_sql})")},
        ]}
    if agg in ("min", "max"):
        if ctype in _NUMERIC_TYPES:
            return {"prim": prims.get(agg, column, sql=f"{agg.upper()}({col_sql})")}
        # 非数值列的 min/max：结果**是这一列已有的某个值**，所以不必进 float 列——把它当维度
        # 加进 grain，归并就是「取字典里最小/最大的那个值」。日期、文本都适用，且精确。
        gi = grain.add(col_sql, column, ctype)
        return {"prim": prims.get(f"{agg}val", column, grain=gi)}
    if agg == "count_distinct":
        # 加进 grain 是关键：去重数归并不了，但「出现过哪些值」可以——只要那一列在行轴上。
        gi = grain.add(col_sql, column, ctype)
        return {"prim": prims.get("distinct", column, grain=gi)}
    errors.append(_err_at(path, "BAD_OPERATOR", f"未知的聚合「{agg}」"))
    return None


# 归并树里那些**节点**的键（二元四个，`pct` 是一元）。写成一份名单而不是散在两处 `if` 里：
# 收集原语（`_tree_prims`）与求值（`reduce_component.resolve`）必须认同一组节点，漏一个的症状
# 是「这一列默默算不出来」。**一元节点也存成单元素数组**（见 `_decompose` 的 `pct` 那一支）——
# 就是为了让下面这个「键 → 子树数组」的走法对所有节点都成立。
_TREE_NODES = ("div", "sub", "add", "mul", "pct")


def _tree_prims(tree, out: set, nodes: set | None = None):
    """收原语。给了 `nodes` 就顺手把**用到了哪些节点**也收下来（调用方据此判断要不要为
    `pct` 额外维护一个根累加器——它是这一层唯一「要另算一遍」的节点）。"""
    for k in _TREE_NODES:
        if k in tree:
            if nodes is not None:
                nodes.add(k)
            for side in tree[k]:
                _tree_prims(side, out, nodes)
            return
    out.add(tree["prim"])


# ---------------------------------------------------------------------------
# 编译
# ---------------------------------------------------------------------------

def _drill_of(comp: dict) -> tuple[list[dict], list[str]]:
    """这台卡片的 `(步骤表, 阶梯)`——**物化层唯一的阶梯读取口**。

    真源是 `steps`，`levels` 只是它的派生视图（§2 第 4 条：换真源就是换一个访问器的实现，于是
    物化层——cube 阶梯、`drillGrain`、字节布局——一行都不改）。老定义（`{levels, into}`）由
    `_normalize_drill` 按 §2.1 当场升级，与 `report_schema` 走的是同一处代码（同语言内只许有
    一处实现）。

    **读错了不会报错**：只写 `steps` 的定义若被当成「没有阶梯」，`drillGrain` 就是空的——作者在
    面板上配好的下钻在产物里一次都点不动，而校验一路全绿（§12 第 23 条）。

    合法性已经由 `report_schema._validate_drill` 在落盘前判过一遍（链、`how`、维度名、级数上限、
    与轴对齐、过滤预算），走到这儿的一定是合法输入——这里只归一，不重复实现那套判据。
    """
    drill = comp.get("drill")
    if not isinstance(drill, dict):
        return [], []
    return _normalize_drill(drill)


def _component_queries(report: dict):
    """→ `[(组件 id, query, json 路径, 阶梯, 组件定义)]`，只要取数的组件（text 组件没有 data.query）。

    第五项是**组件定义本身**（T8 加的）：对照期那一档的配置在 `component.compare` 上，而
    「这台卡片要不要多归并一棵对照树」只有它说得出。从前这里只回查询，于是 `_grain_pass`
    拿不到 `compare`——它手上只有 `query`，而 `compare` 与 `query` 是兄弟键，不在它里面。

    **`topN` / `having` 用的那个度量靠一条恒真式在 grain 里**（A3.4）：`_grain_pass` 第 3 步
    按 `query.measures` 建归并树，而 `report_schema` 要求这两个算子的 `measure` **必须是本卡
    `measures` 之一**——于是它必然已经进 grain 了。改动那一段（尤其把 grain 收窄成「只放画得
    出来的度量」）时要重核这一条：少了排序键，归并层取不出那个数，那张卡的次序会**静默**
    退化成 grain 的行序，画出来像「这张表没排序」——不报错、也不缺数据。
    """
    out = []
    for pi, page in enumerate(report.get("pages") or []):
        if not isinstance(page, dict):
            continue
        for ci, comp in enumerate(page.get("components") or []):
            if not isinstance(comp, dict):
                continue
            query = (comp.get("data") or {}).get("query")
            if isinstance(query, dict):
                _steps, levels = _drill_of(comp)
                out.append((comp.get("id"), query, f"pages[{pi}].components[{ci}]", levels, comp))
    return out


def _is_detail(entry) -> bool:
    """这一条是不是**明细卡**（`data.query.mode:'detail'`，T5）。"""
    return (entry[1].get("mode") or "") == "detail"


def _cube_components(report: dict):
    """`_component_queries` 里**真进物化数据**的那些——明细卡整张摘掉（T5，见 `build_cube` 的说明）。

    **进 cube 的名单与进 header 的名单必须是同一份**：`reduce_component` 拿 `cid` 去
    `header["components"]` 里找视图，找不着就 `KeyError`——而 `_reconcile` 会逐个组件把 header
    翻一遍。摘一次、两处共用，就是为了让「谁在 header 里」只有一个答案：早先这里只摘了
    `build_cube` 那一处，于是「一张明细表 + 一张汇总表」的报表（很常见的搭配）保存时在
    `_reconcile` 里崩掉：明细卡是 c_2，header 里根本没有 c_2。
    """
    return [c for c in _component_queries(report) if not _is_detail(c)]


def _source_ids(report: dict) -> list[str]:
    """报表声明的源 id，按声明次序。"""
    return [s["id"] for s in (report.get("dataSources") or [])
            if isinstance(s, dict) and isinstance(s.get("id"), str) and s["id"]]


def _component_source(comp: dict, first_id: str | None) -> str | None:
    """这个组件打在哪份源上。`data.source` 缺省 = **第一份源**（协议里两条缺省之一，另一条是
    `source.sheet` 缺省 = 整份数据集交给 `plan`）。"""
    got = (comp.get("data") or {}).get("source")
    return got if isinstance(got, str) and got else first_id


def _measure_filter_cards(report: dict, sids: set | None = None) -> list:
    """配了「前 N」或「指标筛选」的取数组件 id（A3）。

    给了 `sids` 就只要打在这些源上的（`None` = 不过滤）——归属按 `data.source`、缺省第一份源，
    与 `_slice_for_source` 同一条规则，连 `sid` 的兜底值也照抄（没有 `dataSources` 的老文档里
    两边都是 `"source"`）。这条只用来**拦**，不参与取数：`build_cube` 那边是照抄进视图。
    """
    first = (_source_ids(report) or [None])[0]
    out = []
    for cid, query, _path, _levels, comp in _component_queries(report):
        if not (query.get("topN") or query.get("having")):
            continue
        if sids is not None and (_component_source(comp, first) or "source") not in sids:
            continue
        out.append(cid if isinstance(cid, str) and cid else "（未命名组件）")
    return out


def _slice_for_source(report: dict, source_id: str, first_id: str | None, n_sources: int,
                      model: dict, profile: dict) -> dict:
    """把整份报表切成**只属于这一份源**的那一份：它的组件 + 它认得出的筛选器。

    组件按 `data.source`（缺省 = 第一份源）。筛选器：显式写了 `sources` 就只看那个集合，
    否则**按字段名自动**——与客户端 `report-sources.filterHits` 同一条规则。单源文档一律
    算命中（那时「按名」无从谈起，存量的一字不改照旧）。

    切完照旧喂给 `build_cube`，它因此不需要知道「多源」这回事：子模型只有一张表（`for_source`
    收窄过），`MULTI_SHEET` 那条早退成了兜底，`_reconcile` 拿到的也自然是本源的查询与筛选器。
    """
    pages = []
    for page in report.get("pages") or []:
        if not isinstance(page, dict):
            continue
        comps = [c for c in (page.get("components") or [])
                 if isinstance(c, dict) and _component_source(c, first_id) == source_id]
        pages.append({**page, "components": comps})

    filters = []
    for f in report.get("filters") or []:
        if not isinstance(f, dict):
            continue
        limit = f.get("sources")
        if isinstance(limit, list) and limit:
            if source_id in limit:
                filters.append(f)
            continue
        # 「认得与否」按控件类型分岔（`_filter_field_resolves`）：`number` 那一档问的是**指标**，
        # 拿维度那条探测去问它恒为假——多源报表里这条筛选器会一份源都吃不到，控件当场变哑。
        if n_sources <= 1 or _filter_field_resolves(f, model, profile):
            filters.append(f)
    return {**report, "pages": pages, "filters": filters}


def _effective_sort(query: dict, aliases: list, roles: list):
    """组件输出的**完整**次序，作为 `[[字段, 方向], …]`。

    `query_dsl.plan` 里那三条规则在这里重写了一遍（没给 sort 就默认第一个度量降序、再补上
    其余别名升序）。这不是抄 SQL——是把「排序意图」从那条 SQL 里取出来给 runtime 用；
    重写的代价是两边可能对不上，所以对账会**逐行比对次序**（见 `_reconcile`）。
    """
    order = []
    for s in query.get("sort") or []:
        if isinstance(s, dict) and s.get("field") in aliases:
            order.append([s["field"], s.get("direction") or "asc"])
    if not order:
        first = next((a for a, r in zip(aliases, roles) if r == "measure"), None)
        if first:
            order.append([first, "desc"])
    have = {f for f, _ in order}
    order.extend([a, "asc"] for a in aliases if a not in have)
    return order


def _dict_key(v):
    """同一列里两个值算不算同一个。**类型要带上**——`1` 与 `"1"` 在同一列里不会是同一组
    （DuckDB 的 GROUP BY 也不会把它们并起来），不带类型的话字典会少一个取值、下标全错位。"""
    if v is None:
        return ("null",)
    return (type(v).__name__, str(v))


def _distinct_where(con, table: str, term: dict) -> list:
    """一条过滤条件 → 「该列允许出现哪些取值」，**交给数据库去比**。

    为什么不在 python 里比：字典里存的是 `_jsonable` 过的原值，过滤条件里的 value 是 JSON
    原样，两者在「数字 vs 字符串」上未必同型——python 里 `100 == '100'` 是 False，
    DuckDB 里却会隐式转换。让数据库跑**和直查时同一条 WHERE**，就没有第二套类型规则可言。

    `sql == col` 的那几条是**没有条件**的（`filter_term` 对纯列不拼表达式），丢掉而不是拼个空括号。
    （从前这里还立着一个 `_static_where`：明细帧的取样 SQL 与它共用同一段 WHERE。明细帧删掉之后
    只剩这一个调用方，也就没必要再留一层。）
    """
    if term.get("sql") and term["sql"] != term["col"]:
        where = f"({term['sql']})"
        params = list(term.get("params") or [])
    else:
        where, params = "", []
    sql = f"SELECT DISTINCT {term['col']} FROM {table}"
    if where:
        sql += " WHERE " + where
    return [_jsonable(r[0]) for r in con.execute(sql, params).fetchall()]


def _grain_pass(planned, report, sheet_model, phys, table, con, cap: int):
    """步骤 2–6：建 grain / 视图 / 筛选器映射，再一条 SQL 把整张 cube 拉出来。

    `cap` = 每台卡片的阶梯**最多用几级**（§7.3 的逐级回退）。抽出这一步就是为了让它能重跑：
    「带上全部阶梯超限 → 少一级再算」只能整段重来——grain 的列序、下标、字典编码全都建在这上面，
    从一份建好的 grain 里抽掉一列再做对齐，比重建一次更容易错。

    → `{"rows": …}` 加那几样中间产物；解析不了就是 `{"errors": …}`（错误已进列表）。"""
    grain, prims = _Grain(), _Prims()
    errors: list[dict] = []
    views: dict[str, dict] = {}
    filter_grain: dict[str, int] = {}
    # 层名 → 行轴下标（**跨卡片**，所以挂在头部而不是各视图里）：面包屑是按源共享的一条路径，
    # 每一级都得能落到这一列上——包括那些**自己没有阶梯**的卡片（KPI、跨维度卡片，§3.6）。
    # 只有阶梯上的那几级进得来，因为只有它们的名字一定是语义名：卡片自己的 `dimNames` 在对象
    # 形态（`{column, transform}`）下是物理列名，而层名永远是语义名。
    drill_grain: dict[str, int] = {}
    # (组件 id, 哪一种同期) —— 建视图时**还不知道**时间轴是哪条筛选器（筛选器在第 5 步才编，
    # 而且可能因为本源解析不出而跳过），所以先记下来，第 5 步之后再补 `compare` 那一段。
    period_views: list[tuple[str, str]] = []

    for cid, query, p, path, levels, comp in planned:
        # --- 2. 维度：组件声明的每一个都要在行轴上 ---
        dim_idx = []
        for i, entry in enumerate(query.get("dimensions") or []):
            got = dim_entry_sql(entry, sheet_model, phys, errors, f"{path}.dimensions[{i}]")
            if got is None:
                return {"errors": errors, "message": "组件的分组维度解析不了"}
            # 第 4 项（是不是日期轴）只有迷你趋势要，这一处只落前三项
            alias, sql, dtype, *_ = got
            dim_idx.append(grain.add(sql, alias, dtype))

        # --- 2b. 阶梯：每一级也加进行轴（§7.1）---
        #
        #  阶梯的前几项与 `dims` 是同一根轴（`report_schema.DRILL_LEVEL_MISMATCH` 保证的），
        #  而 `_Grain.add` 按 SQL 去重——所以「阶梯里已经在别的组件/别的维度里声明过的那几列」
        #  一个字节都不多占，零成本。`names` 直接用阶梯上的名字（那一级写的就是语义维度名，
        #  与 `plan` 给排序字段用的输出列名同一套）——不是 `grain.cols[gi]["name"]`：
        #  对象形态的轴在行轴上的名字是**物理列名**，两者在深度 0 时对不上（§3.3 那条注）。
        drill_idx, drill_names = [], []
        for i, lv in enumerate(levels[:cap]):
            got = dim_entry_sql(lv, sheet_model, phys, errors, f"{path}.drill.levels[{i}]")
            if got is None:
                return {"errors": errors, "message": "下钻阶梯解析不了"}
            alias, sql, dtype, *_ = got
            drill_idx.append(grain.add(sql, alias, dtype))
            drill_names.append(alias)
            # 层名就是键（`levels` 每一项都是字符串，`report_schema` 校验过）：`alias` 对字符串
            # 形态就是那个语义名。不同卡片写同一级时后面那次覆盖前一次，指向的还是同一列。
            drill_grain[lv] = drill_idx[-1]

        # --- 3. 度量：分解成原语 + 归并树 ---
        aliases = [c["name"] for c in p["columns"]]
        roles = [c["role"] for c in p["columns"]]
        trees = []
        for i, item in enumerate((query.get("measures") or [])[:MAX_QUERY_MEASURES]):
            if isinstance(item, str):
                measure = semantic.measure_entry(sheet_model, phys, item)
                expr = measure.get("expression") if measure else None
                if expr is None:
                    return {"errors": errors, "message": f"指标「{item}」解析不了"}
            else:
                expr = item
            tree = _decompose(expr, sheet_model, phys, prims, grain, errors,
                              f"{path}.measures[{i}]")
            if tree is None:
                return {"errors": errors, "message": "指标分解不了"}
            trees.append(tree)

        # --- 3b. 对照期（T8）：把第一棵树的**副本插在它后面**，它归并时改走平移后的那条窗 ---
        #
        #  **插在 1 号位而不是追加到末尾**：这一列的读法是「取数结果里的第二个指标列」
        # （`report-compare.compareModel` 的 `measures[1]`，与 `kind==='measure'` 那一档同一个
        # 位置）。追加到末尾的话，一条有两个指标的查询会把真正的 m1 留在 1 号位上——对照那一列
        # 画的是 m1，而它看起来完全正常。插在 1 号位则在任何指标条数下都指着那一列。
        #
        #  名字**照抄第一个指标**：两列本来就是同一个指标的两次归并，`numberFormats` 按列名找
        #  格式，因此对照列自动拿到同一条格式（不必再给格式表加一个「第二个指标」的口子）。
        #
        #  `mode` 由 `report_schema` 保证是 prev/yoy（它必写），这里只读不猜。
        cmp_cfg = comp.get("compare") if isinstance(comp, dict) else None
        base_cfg = cmp_cfg.get("baseline") if isinstance(cmp_cfg, dict) else None
        has_base = isinstance(base_cfg, dict) and base_cfg.get("kind") == "period" and bool(trees)
        if has_base:
            trees.insert(1, trees[0])
            period_views.append((cid, base_cfg.get("mode")))

        # --- 3c. 迷你趋势（T9）：这台卡片**再按一条日期轴归并一遍** ---
        #
        #  它是 cube 的一次视图，**不是一次新查询**（设计见 `docs/REPORT-TASK-PLAN-V2.md` §4.2 的
        #  T9 那一行与 §4.12）：这一段只把「按哪条日期轴、
        #  取末几期」写进视图，归并本身仍走 `reduce_component`（`spark_series` 换一套维度再调它
        #  一次，与合计/小计那两条路同款）。所以筛选器一拨它跟着重画、产物里那段 runtime 也
        #  不必多一条取数路径。
        #
        #  日期这一关**在这儿判**：只有生成期手上有画像。判据用 `dim_entry_sql` 的第 4 项
        #  （`semantic.is_date_like`，看值不看列名）——与「这列能不能套 date_trunc」
        #  「该不该给日期控件」同一条。**不能拿 `grain` 的 `type` 去近似**：那一项是物理列类型，
        #  中文 Excel 导出那种文本日期列会被误判成非日期，而它们在真实数据里是常态。
        #  一台卡片没有度量时整段跳过（没有线可画），不报错。
        spark_cfg = comp.get("spark") if isinstance(comp, dict) else None
        spark = None
        if isinstance(spark_cfg, dict) and trees:
            got = dim_entry_sql(spark_cfg.get("dimension"), sheet_model, phys, errors,
                                f"{path}.spark.dimension")
            if got is None:
                return {"errors": errors, "message": "迷你趋势的日期维度解析不了"}
            alias, sql, dtype, is_date = got
            if not is_date:
                errors.append(_err_at(f"{path}.spark.dimension", "SPARK_NOT_DATE",
                                      f"「{alias}」不是日期列，画不出趋势",
                                      fieldType=dtype,
                                      hint="迷你趋势要一条日期轴：换一列，或给这一列加个粒度（按月/季/年）"))
                return {"errors": errors, "message": "迷你趋势的日期维度不是日期列"}
            # 与别的维度一样走 `_Grain.add`（按 SQL 去重）：这条轴**常常已经在行轴上了**
            # （同一份源里另有一张按月的图），那时一个字节都不多占。
            spark = (grain.add(sql, alias, dtype), alias, spark_cfg.get("points"))

        # --- 4. 组件自己的那几条过滤：编译成「这一列允许出现哪些取值」 ---
        static_values: dict[str, list] = {}
        for j, f in enumerate((query.get("filters") or [])[:MAX_FILTERS]):
            if not isinstance(f, dict):
                continue
            term = filter_term(f, sheet_model, phys, errors, f"{path}.filters[{j}]")
            if term is None:
                return {"errors": errors, "message": "组件的过滤条件编译不了"}
            gi = grain.add(term["col"], f.get("field"), term["type"])
            # 同一列写了两条过滤时是**后一条覆盖前一条**（既有的口径）。
            static_values[str(gi)] = _distinct_where(con, table, term)

        measure_names = [a for a, r in zip(aliases, roles) if r == "measure"]
        if has_base:
            # 对照那一列的名字与本期同名（见上面 3b 那段）。**`p["columns"]` 不跟着改**：
            # 它是 plan 的输出列清单，直查那条 SQL 只出得来本期那几列，把对照列写进去会让
            # `_reconcile` 拿一份它算不出来的列序去比。
            measure_names.insert(1, measure_names[0])
        views[cid] = {
            "dims": dim_idx,
            "dimNames": [a for a, r in zip(aliases, roles) if r == "dimension"],
            "measures": measure_names,
            "trees": trees,
            "staticValues": static_values,
            "sort": _effective_sort(query, aliases, roles),
            "limit": p["limit"],
        }
        # 阶梯这一级**实际物化到了第几层**要跟着 cube 走：回退发生在生成期，而产物里那句
        # 「能不能点」是生成期烘死的（`j < maxDepth`），两边必须说的是同一件事。
        # 空阶梯整个键不写——表现层判的就是「这个键在不在」。
        if drill_idx:
            views[cid]["drill"] = {"grain": drill_idx, "names": drill_names}

        # --- 4b. 归并之后的两个算子（A3）：指标筛选 / 前 N ---
        #
        #  **照抄进视图，一个字都不改**：`sort` / `limit` 是同一处、同一个理由——归并层
        #  （客户端 `reduceComponent`，也就是产物里那段 runtime 本身）读的是视图，放这儿
        #  就不必给那一串调用点各加一个参数（加参数就要五个面各记得传一次，漏一个的症状是
        #  「屏幕上筛了、导出没筛」，而那是**产物与画布对不上**里最难查的一类）。
        #
        #  **为什么不在 SQL 里算**（A3 的核心）：cube 是预聚合的，SQL 里取前 N 等于「按全量
        #  取前 N 组」——读者拨了筛选器之后还是那 N 组，图表上看着正常、口径是错的。
        #
        #  **sidecar 自己的 `reduce_component` 刻意不实现它们**（视图里带着也不读）：
        #  它唯一的用途是给 `_reconcile` 当「归并这一半」的镜子，而直查那条 SQL 里没有这
        #  两个算子、也不该有（见 `_reconcile` 那一段）。两个算子因此**只有 JS 一份实现**，
        #  次序规则（先筛后取、同分按 grain 字典序）也就只有一处要说清。
        if query.get("topN") is not None:
            views[cid]["topN"] = query["topN"]
        if query.get("having") is not None:
            views[cid]["having"] = query["having"]

        # 迷你趋势那条日期轴（T9）。第 3c 步已经解析过、也已经进 grain 了，这里只是把它和
        # 卡片对上。`dims`/`dimNames` 是**一对**（与视图自己那两个同形）：归并时
        # `spark_series` 把这一对换上去，别的（树、静态过滤、面包屑）原样沿用。
        if spark is not None:
            views[cid]["spark"] = {"dims": [spark[0]], "dimNames": [spark[1]], "points": spark[2]}

    # --- 5. 报表级筛选器：字段也必须在行轴上（否则拨了它没有一列可筛） ---
    #
    #  拿到手的 report 是**按本源切好的**（见 `_slice_for_source`），所以别的源的筛选器压根不在。
    #  剩下还可能编不出来的只有一种：`_fields_resolve` 判「认得」而 `filter_term` 编不出来
    #  （两条路探测的深浅不同：一个只试维度，一个要连 SQL 一起拼）。这时**跳过它、不报错**——
    #  出问题的是「这一列筛不了」，而它已经保证在别的源里筛得着；算成整份 cube 的错，等于让
    #  一份源把整张报表拖下水。真正「一条都筛不着」的筛选器由 `report_schema._validate_filters`
    #  在落盘时拦下，那才是闸。单源文档下这一条从不触发（`dropped` 恒空），行为与之前逐字相同。
    dropped: list[str] = []
    filter_control: dict[str, str] = {}
    # **指标筛选器（§22.5）不进 `filterGrain`**：那本字典收的是「聚合**之前**按维度取值收窄」
    # 的位掩码，而 `control == "number"` 那一条比的是**聚合之后**的数（它变成一条 `having`
    # 挂在视图上，见第 4b 步的对偶）。两条通道互不相干，拿它去 `filter_term` 只会得到一个
    # 「这一列筛不了」——而那是**正常的**，不是错。可是**「这一份源受它管」这件事仍然要记**：
    # 全局那道「一条筛选器在没降级的源里都筛不着 → 拒存」的闸读的就是 `filterIds`，
    # 漏记 = 凡是带指标筛选器的报表一律存不下去。
    measure_filter_ids: list[str] = []
    for i, f in enumerate(report.get("filters") or []):
        if not isinstance(f, dict) or not f.get("field"):
            continue
        if f.get("control") == "number":
            # 走到这里就说明按源切分那一趟（`_slice_for_source`）已经判过「这份源认得这个指标」，
            # 所以这里只记名字、不再探一次（那一趟的判据就是 `_measure_resolve`）。
            measure_filter_ids.append(f.get("id"))
            continue
        # 探针固定用 `=`：它只需要问出「这一列是哪一列、什么类型」，不必真去筛。
        # **这个选择对日期筛选器同样成立**——`=` 与 `between`/`>=`/`<=` 在 `filter_term` 里
        # 走的是同一条取列分支（维度过 `_dim_sql` 套 date_trunc；真实日期列一律截到天），
        # 所以探到的 `col` 就是范围筛选真正要比的那一列；反过来若改成范围算子，字符列会被
        # `_RANGE_OPS` 那条类型检查挡下，探针反而探不到。
        # `control` 必须原样带进去：文本日期列上「用户配了日期控件」是 `looks_like_date`
        # 之外的一条判据，探针漏了它就会与真正的筛选取到两个不同的表达式、对不上轴。
        local: list[dict] = []
        term = filter_term({"field": f["field"], "op": "=", "value": None,
                            "control": f.get("control")},
                           sheet_model, phys, local, f"filters[{i}].field")
        if term is None:
            dropped.append(f.get("id"))
            continue
        filter_grain[f["id"]] = grain.add(term["col"], f["field"], term["type"])
        # 控件类型随 cube 头走：runtime 与 `_allowed` 手上都只有 header，而「怎么解释这条
        # 选择」（`["a"]` 是一个取值还是范围起点）全看控件类型。放进头里就不必给
        # `reduce_component` / `reduceComponent` 加参数，两边白拿。
        filter_control[f["id"]] = f.get("control") or "select"

    # --- 5b. 对照期那条时间轴（T8）---
    #
    #  到这儿才补 `compare`，因为它要的 filter id 在第 5 步才编得出来。**「一条都没有」也要写**：
    #  `report_schema` 在落盘时保证文档里有恰好一条日期区间，但这一份源里可能编不出它
    #  （`dropped`），那时 `filter` 给 `None`——runtime 在 `filterGrain` 里找不到这个 id，对照
    #  那一列就是空的（「没有窗就没有对照」）。**整个键不写是不行的**：不写的话那一列会落回
    #  本期，差额恒等于 0，看着像这份数据真的持平——本仓最贵的那类静默错误。
    if period_views:
        want = next((f for f in (report.get("filters") or [])
                     if isinstance(f, dict) and f.get("control") == "dateRange"), None)
        fid = want.get("id") if isinstance(want, dict) else None
        if fid not in filter_grain:
            fid = None
        for cid, mode in period_views:
            # `on: 1` —— 对照那棵树插在 1 号位（见第 3b 步），渲染侧读的也正是「第二个指标列」。
            views[cid]["compare"] = {"mode": mode, "filter": fid, "on": 1}

    if errors:
        return {"errors": errors, "message": "物化数据编译失败"}

    # --- 6. 一条 SQL 把整张 cube 拉出来 ---
    float_pids = [x["id"] for x in prims.items if x["kind"] not in _INDEX_KINDS]
    select = [f"{c['sql']} AS {_q('g' + str(i))}" for i, c in enumerate(grain.cols)]
    select += [f"{x['sql']} AS {_q(x['id'])}" for x in prims.items if x["id"] in float_pids]
    sql = "SELECT " + ", ".join(select) + f" FROM {table}"
    if grain.cols:
        sql += " GROUP BY " + ", ".join(str(i) for i in range(1, len(grain.cols) + 1))
        # **行序必须钉死**（§5.6 那条「扫描顺序不稳定」同样适用于行轴本身，不只是取样 SQL）：
        # 字典是**按取到的行序**建的，不排序的话同一份数据重存两次会得到两份不同的字典
        # ——表现是同一份报表的 `dataHash` 每次都变、产物字节每次都不同，而数字一个都没错，
        # 所以除了「重跑一次逐位相同」这条判据，没有任何东西能发现它（对账发现不了：runtime
        # 出数前会按 `_effective_sort` 重排，对账比的是排完之后的行）。
        # 按 `GROUP BY` 的那几列排（位置下标），既是全序（分组键唯一）又只用排分组键。
        sql += " ORDER BY " + ", ".join(str(i) for i in range(1, len(grain.cols) + 1))

    return {"rows": con.execute(sql).fetchall(), "grain": grain, "prims": prims,
            "views": views, "filterGrain": filter_grain, "filterControl": filter_control,
            "drillGrain": drill_grain, "dropped": dropped,
            "measureFilterIds": measure_filter_ids,
            "floatPids": float_pids, "sql": sql}


def _pivot_too_wide(planned, grain_cols) -> str | None:
    """透视表（A2）的列轴取值数超了 `MAX_PIVOT_COLUMNS` → 一句给用户看的话；没超就是 `None`。

    **列轴取值的个数** = 那一维在 grain 字典里的条目数（字典就是按本源的全部行建的，所以这是
    上界——读者当前筛选下真实的列数只会更少，理由见常量那一段）。

    维度名按 **`plan` 给的输出列名**认：与渲染侧 `report-cell.pivotValues` 是同一把尺子
    （它逐字比 `columns[].name`）。grain 那几列的名字也是同一处算出来的
    （`query_dsl.dim_entry_sql` 的别名，`plan` 与 `report_cube` 共用），所以逐字比得起来。

    认不到就当没配：那是形状不对，`report_schema._validate_table_columns` 已经报过一条
    `UNKNOWN_COLUMN`——这里再报一条只是把同一个错说两遍，而这条路上的措辞还得再编一套。"""
    for _cid, _query, p, _path, _levels, comp in planned:
        cfg = comp.get("table")
        pivot = cfg.get("pivot") if isinstance(cfg, dict) else None
        if not isinstance(pivot, str) or not pivot:
            continue
        col = next((c for c in grain_cols if c.get("name") == pivot), None)
        if col is None:
            continue
        n = len(col.get("dict") or [])
        if n > MAX_PIVOT_COLUMNS:
            return (f"透视表的列轴「{pivot}」有 {n} 个取值、超过 {MAX_PIVOT_COLUMNS} 列上限"
                    f"（列轴要换一个取值少一些的维度，或者把这张表的 pivot 去掉）")
    return None


def build_cube(report: dict, model: dict, profile: dict, con):
    """→ cube 的字节与绑定哈希，或者一个「建不了」的结论。

    三态（调用方据此决定保存成不成功）：
      `{"ok": True, "data": …, "dataHash": …}`  cube 建好了
      `{"ok": True, "skipped": …}`              没有 cube，但保存照常（**只可能发生在没有筛选器时**）
      `{"ok": False, "category": "CUBE_UNAVAILABLE"|"CUBE_TOO_LARGE", …}`  拒绝保存
    """
    comps = _component_queries(report)
    if not comps:
        return _skip(report, "NO_DATA", "这张报表没有取数组件")
    # **明细卡不进物化数据**（T5）：cube 的行轴是「维度取值组合 + 度量原语求和」——一份聚合结果
    # 里压根没有原始行，这正是明细表存在的理由（计划 §0④）。把这类卡片在**进 plan 之前**整张摘掉：
    # 它照样出在产物里，数据来自导出时那次快照（`values`），只是不跟着筛选栏动（产物上挂角标说明）。
    #
    # 摘光之后**不走 `_skip`**：那条路对「有筛选器」的报表是**拒绝保存**（筛选栏靠 cube 才动得起来），
    # 而这里那份产物里**根本没有筛选栏**（筛选栏要 cube 才出）——一条拨不动的筛选栏不会出现在读者
    # 眼前，拒绝保存反而是拿一件不会发生的事挡住用户。上面那一跳（整份报表连取数组件都没有）
    # 照旧走 `_skip`：那种报表今天就是这么存的，口径一个字不改。
    #
    # **摘的规则是 `_cube_components` 那一份**，`_reconcile` 也走它——两边各摘各的，就会出现
    # 「header 里没有、对账却去要」的 KeyError（那份报表里只要有明细卡就一定崩）。
    comps = _cube_components(report)
    if not comps:
        return {"ok": True, "skipped": "DETAIL_ONLY",
                "message": "这张报表只有明细表，明细不进物化数据（报表照常保存）"}

    # --- 1. 逐个组件校验。cube 只信 plan 的结论，不自己去猜某个名字是不是维度 ---
    planned = []
    for cid, query, path, levels, comp in comps:
        p = plan(query, model, profile)
        if "errors" in p:
            return {"ok": False, "category": "REPORT_INVALID", "errors": p["errors"],
                    "message": "报表里的查询有误，先修好再保存"}
        # `levels` 是派生视图（画阶梯用），真源是组件定义里的 `steps`（§2 第 4 条）——物化层只
        # 认这一份派生结果，所以 `steps` 到这儿就没有第二个用处了。
        planned.append((cid, query, p, path, levels, comp))

    # 一份源 = 一张表（`_slice_for_source` 配 `for_source` 之后），所以这里**只可能**有一张。
    # 留着不是「万一」：直接调 `build_cube` 的人（测试、将来的别的调用方）手上是整份报表，
    # 那时的结论仍然该是「没有共同的行轴」。
    sheets = {p["sheet"] for _, _, p, _, _, _ in planned}
    if len(sheets) > 1:
        return _skip(report, "MULTI_SHEET",
                     f"这张报表的组件分别取的是 {len(sheets)} 张不同的表，没有共同的行轴")
    sheet_model, sheet_name, phys = resolve_sheet(next(iter(sheets)), model, profile)
    if sheet_model is None:
        return {"ok": False, "category": "CUBE_UNAVAILABLE", "errors": [phys],
                "message": "找不到组件取数的那张表"}
    table = _q(sheet_model["tableName"])

    # --- 2–6. 建行轴、拉数据。**阶梯超限就少一级再来**（§7.3）---
    #
    #  阶梯不适用「整体丢弃」那条硬规则：那会让产物在少数报表上彻底不能下钻，与「产物能下钻」
    #  直接冲突。逐级回退让「钻得浅一点」成为代价，而不是「一次都不能钻」。**连一级都放不下的
    #  时候仍然拒绝保存**——那时的行数是结构性的（比如 `count_distinct` 已经把 grain 拖到明细），
    #  硬塞进去只会得到一份内嵌不下、或者数字对不上的产物。
    cap = max((len(entry[3]) for entry in planned), default=0)
    got = _grain_pass(planned, report, sheet_model, phys, table, con, cap)
    while "errors" not in got and len(got["rows"]) > MAX_CUBE_ROWS and cap > 0:
        cap -= 1
        got = _grain_pass(planned, report, sheet_model, phys, table, con, cap)
    if "errors" in got:
        return _invalid(got["errors"], got["message"])
    grain, prims, views = got["grain"], got["prims"], got["views"]
    rows = got["rows"]
    if len(rows) > MAX_CUBE_ROWS:
        # 不截断：截断出来的数字是错的，而且**看不出来**。宁可说「存不下去」，
        # 并说清是哪几列把行数顶上去的——用户去掉一个筛选字段就能存。
        return _skip(report, "TOO_MANY_ROWS",
                     f"物化数据有 {len(rows)} 行、超过 {MAX_CUBE_ROWS} 行上限",
                     rowCount=len(rows), limit=MAX_CUBE_ROWS,
                     grain=[c["name"] for c in grain.cols])
    filter_grain, filter_control, dropped = got["filterGrain"], got["filterControl"], got["dropped"]
    float_pids = got["floatPids"]

    # --- 7. 字典编码 ---
    for c in grain.cols:
        c["dict"], c["_seen"], c["_idx"] = [], {}, []
    for row in rows:
        for ci, c in enumerate(grain.cols):
            v = _jsonable(row[ci])
            key = _dict_key(v)
            idx = c["_seen"].get(key)
            if idx is None:
                idx = len(c["dict"])
                c["_seen"][key] = idx
                c["dict"].append(v)
            c["_idx"].append(idx)

    prim_vals = {pid: [None if row[len(grain.cols) + i] is None else float(row[len(grain.cols) + i])
                       for row in rows]
                 for i, pid in enumerate(float_pids)}

    # --- 7b. 透视表的列轴宽度（A2）---
    #     列轴的取值数**只有到这儿才知道**（字典刚建出来）。超了就照别的 cube 侧超限处理：
    #     `_skip` → 没有筛选器的报表降级成「卡片不随筛选动」照样存，有筛选器的整份拒。
    #     渲染侧照样有兜底（`report-cell.pivotValues`），但**兜不住宽度**：它只负责把行折成列，
    #     列轴有多少个取值它就画多少列——所以这个闸只能在数据这一侧。
    wide = _pivot_too_wide(planned, grain.cols)
    if wide is not None:
        return _skip(report, "PIVOT_TOO_WIDE", wide)

    # 组件的静态过滤：取值集合 → 字典下标集合。走 `_seen`（与建字典同一个键函数），
    # 所以「数据库判等的值」与「字典里那个值」必然落在同一个下标上。
    for view in views.values():
        static = {}
        for gi_s, values in view["staticValues"].items():
            seen = grain.cols[int(gi_s)]["_seen"]
            static[gi_s] = sorted({i for i in (seen.get(_dict_key(v)) for v in values)
                                   if i is not None})
        view["static"] = static
        del view["staticValues"]

    header = {
        "v": CUBE_VERSION,
        "sheet": sheet_name,
        "rowCount": len(rows),
        "grain": [{"name": c["name"], "type": c["type"], "dict": c["dict"]} for c in grain.cols],
        "prims": prims.items,
        "filterGrain": filter_grain,
        "filterControl": filter_control,
        "drillGrain": got["drillGrain"],
        "components": views,
    }
    payload = encode_cube(header, [c["_idx"] for c in grain.cols], prim_vals)

    # --- 8. 对账：runtime 的归并结果必须与直接跑一遍 DSL 逐行相同 ---
    #     对账拿到的 report 要把**没进 filterGrain 的筛选器摘掉**：`_compiled_filters` 会把
    #     `report.filters` 全编进探测查询，留着那几条就等于拿一个本源用不了的字段去问本源，
    #     对账必然报「合不拢」——而那正是上面刻意跳过的那些。
    kept = [f for f in (report.get("filters") or [])
            if isinstance(f, dict) and f.get("id") in filter_grain]
    cols = {"rowCount": len(rows), "grain": [c["_idx"] for c in grain.cols], "prims": prim_vals}
    mismatch = _reconcile({**report, "filters": kept}, model, profile, con, header, cols)
    if mismatch:
        return mismatch

    blob = gzip.compress(payload, 6)
    # `filterIds` 是「这一份源受哪几条筛选器管」——调用方据此拼出跨源的筛选作用域
    # （`report_cube` 的 `filterScope`），也是产物里那条筛选栏该有哪些选项的依据。
    # **指标筛选器（§22.5）算「受它管」而不进 `filterGrain`**（它没有可筛的维度列，那本字典
    # 收不下它）：漏记的后果是全局那道「在没降级的源里都筛不着」的闸把整份报表判成存不下去。
    return {"ok": True, "rowCount": len(rows), "bytes": len(blob),
            "filterIds": list(filter_grain) + got["measureFilterIds"],
            "droppedFilters": dropped,
            "dataHash": "sha256:" + hashlib.sha256(payload).hexdigest(),
            "data": base64.b64encode(blob).decode("ascii")}


def _invalid(errors: list, message: str):
    return {"ok": False, "category": "CUBE_UNAVAILABLE", "errors": errors, "message": message}


# `_skip` 在「照样能存」那一支给消息加的尾巴。它是给**降级角标**看的（那份数据源上要写清
# 这张报表只是没有物化数据）；`cube_build` 的 A3 那道闸要把同一句话当**拒存理由**引用时，
# 得先把它摘掉——「存不下」和「已跳过」摆在同一句里是自相矛盾的。
SKIP_STORED_SUFFIX = "，已跳过物化数据（报表照常保存）"


def _skip(report: dict, reason: str, message: str, **extra):
    """建不了 cube 时的两副面孔。**没有筛选器的报表照样能存**——它今天就是这么存的
    （导出内嵌一份算好的快照），少了 `.dataset` 只是回到今天的行为。有筛选器的报表不行：
    筛选器就是靠这份数据才动得起来，存下去等于给人一条拨了没反应的筛选栏。

    **A3 之后还有第三样要靠这份数据的东西**：「前 N」/「指标筛选」（`topN`/`having`）——它们
    也在归并层。但判据不在这儿：那条闸要逐源看「降级的那一份身上有没有这样的卡片」，所以长在
    `cube_build` 的全局闸那一段。"""
    if (report or {}).get("filters"):
        return {"ok": False, "category": "CUBE_UNAVAILABLE", "reason": reason, **extra,
                "message": f"{message}。这张报表有筛选器，筛选器要靠这份数据才动得起来——"
                           f"先去掉筛选器，或换一份数据源再存。",
                "markdown": f"**存不下**：{message}，而这张报表带了筛选器。"}
    return {"ok": True, "skipped": reason, **extra,
            "message": f"{message}{SKIP_STORED_SUFFIX}"}


def _measure_filter_gate(report: dict, frozen: dict):
    """降级的那几份源上配着「前 N」/「指标筛选」吗？→ 整份拒存的那个结论（没有就回 `None`）。

    这两个算子与筛选栏是同一类东西：它们都在**归并之后**才生效（`reduce_component`、以及产物里
    那段 runtime 就是那一层）。少了那份数据就没有那一步——卡片会照常画出来，画的却是**全部**组，
    秤起来像「这张表本来就没排序」，而不是「少配了一个算子」。与 `_skip` 拒绝「有筛选器却建不出」
    同一条理由，只是那里管的是筛选栏。只看**降级的那几份源**：卡片打在一份建得出来的源上时它
    照样生效，不该被别处的降级连坐。

    单独摆成一个函数是为了**能单独测**：真判据（哪几张卡算在这份源头上）落在一个不碰物化数据的
    小函数上，而端到端那条路要真起一份数据集、真让某一份源建不出来才走得到。
    """
    if not frozen:
        return None
    cards = _measure_filter_cards(report, sids=set(frozen))
    if not cards:
        return None
    who = "、".join(f"「{c}」" for c in cards)
    # 引用的是**降级理由**本身：`_skip` 给「照样能存」那一支加过尾巴，当拒存理由用时要摘掉。
    why = next(iter(frozen.values())).removesuffix(SKIP_STORED_SUFFIX)
    return {"ok": False, "category": "CUBE_UNAVAILABLE", "reason": "MEASURE_FILTER_FROZEN",
            "frozen": frozen,
            "message": f"物化数据建不出来（{why}），而报表里的 {who} 配了「前 N」或"
                       f"「指标筛选」。这两个算子是在数据归并之后才算的，少了这份数据就等于"
                       f"没配——卡片会照常出图、画的却是全部。先去掉这两个算子，"
                       f"或换一份数据源再存。",
            "markdown": f"**存不下**：物化数据建不出来（{why}），而 {who} 配了"
                        f"「前 N」/「指标筛选」。"}


# ---------------------------------------------------------------------------
# 编码 / 解码
# ---------------------------------------------------------------------------

def _pack(values: list, width: int) -> bytes:
    """一列定宽小端整数（列存用）。宽度由**该列自己的字典长度**推（`_width`）——
    `encode_cube` 的行块走它。"""
    code = {1: "B", 2: "H", 4: "I"}[width]
    return struct.pack(f"<{len(values)}{code}", *values) if values else b""

def encode_cube(header: dict, grain_idx: list, prim_vals: dict) -> bytes:
    """`u32 头长 | 头部 JSON(utf8) | 行块`。

    行块是**列存**：先按列把每个分组的字典下标写成定宽小端整数（宽度按该列字典大小选
    1/2/4 字节），再把每个可归并原语的值写成 float64。不走 JSON——今天那份快照每一行都要
    重抄一遍「华东」这类标签，而这里每一行每列只有一个下标。

    空值（NULL）在 float 列里是 NaN：JSON 存不了 NaN，二进制可以，而且 NaN 参与任何算术都
    是 NaN——归并时正好让「这一格没有值」自然传播，不用额外带标志位。
    """
    hb = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    out = [struct.pack("<I", len(hb)), hb]
    for ci, c in enumerate(header["grain"]):
        out.append(_pack(grain_idx[ci], _width(len(c["dict"]))))
    for p in header["prims"]:
        if p["kind"] in _INDEX_KINDS:
            continue
        vals = [math.nan if v is None else v for v in prim_vals[p["id"]]]
        out.append(struct.pack(f"<{len(vals)}d", *vals) if vals else b"")
    return b"".join(out)


def _payload_parts(payload: bytes):
    """只走一遍长度，不取值：→ `(header, 行块)`。

    长度规则与 `decode_cube` 的取值循环是同一套（每列 `rowCount × _width(字典长)`，每个非下标原语
    `rowCount × 8`），两处**共用这一个函数**——分开写就会漂。"""
    (hlen,) = struct.unpack("<I", payload[:4])
    header = json.loads(payload[4:4 + hlen].decode("utf-8"))
    return header, payload[4 + hlen:]


def decode_cube(payload: bytes):
    """`encode_cube` 的逆。**列存**读回来，与 `encode_cube` 的入参同形。

    payload 就是 `u32 头长 | 头部 JSON | 行块`，**行块走完就到头了**：从前尾巴上还挂着明细帧
    （要从这里算出它的起点），2026-09-23 那一版整个去掉之后就不需要那一步了。"""
    header, body = _payload_parts(payload)
    off = 0
    grain = []
    for c in header["grain"]:
        n = header["rowCount"]
        width = _width(len(c["dict"]))
        code = {1: "B", 2: "H", 4: "I"}[width]
        size = n * width
        grain.append(list(struct.unpack(f"<{n}{code}", body[off:off + size])) if n else [])
        off += size
    prims = {}
    for p in header["prims"]:
        if p["kind"] in _INDEX_KINDS:
            continue
        n = header["rowCount"]
        size = n * 8
        vals = struct.unpack(f"<{n}d", body[off:off + size]) if n else ()
        prims[p["id"]] = [None if math.isnan(v) else v for v in vals]
        off += size
    return header, {"rowCount": header["rowCount"], "grain": grain, "prims": prims}


def _width(n: int) -> int:
    if n <= 0x100:
        return 1
    if n <= 0x10000:
        return 2
    return 4


# ---------------------------------------------------------------------------
# 归并（runtime 的参考实现）
# ---------------------------------------------------------------------------

def _default_selection(report: dict) -> dict:
    """筛选栏的初始选择：只取写了 `default` 的那些（与客户端 `initialFilterState` 同规则）。"""
    sel = {}
    for f in (report or {}).get("filters") or []:
        if isinstance(f, dict) and f.get("default") is not None:
            sel[f.get("id")] = f["default"]
    return sel


def _compiled_filters(report: dict, selection: dict) -> list:
    """与客户端 `compileFilters` 同规则：单选编 `=`，多选编 `in`，日期两种都编范围
    （单日期的两端是同一个值），按开口情况选 `between` / `>=` / `<=`，「全部」= 不加条件。

    **`number`（指标筛选器，§22.5）一律不在这里编**：它比的是**聚合之后**的数（`query.having`
    那条通道），而这一份编出来的是 `WHERE`（聚合之前筛行）。与 client 那边那句「一律不在这里编」
    逐字同规则——这支编出来的东西要拿去与 cube 的归并结果对账，多塞一条指标条件进去，对账当场
    报「合不拢」（直查那条 SQL 里没有它，也不该有）。它自己的执行点在归并层
    （`report-dataset.measureHavingOf`），物化、对账、cube 口径一个字节都不受影响。"""
    out = []
    for f in (report or {}).get("filters") or []:
        if not isinstance(f, dict):
            continue
        sel = selection.get(f.get("id"))
        control = f.get("control")
        if control == "number":
            continue
        # `control` 要跟着编出来的条件一起走：它是 `filter_term` 判「这一列按不按日期比」的一条
        # 依据，而 cube 的取列探针（带着 control）与这里的对账查询（不带的话）会取到两个不同的
        # 表达式——那正是「合不拢」，保存当场被拒。两条路必须是同一个 `filter_term` 入参。
        base = {"field": f["field"], "control": control}
        if control == "multi":
            vals = sel if isinstance(sel, list) else ([] if sel is None else [sel])
            if vals:
                out.append({**base, "op": "in", "value": list(vals)})
            continue
        if control in ("dateRange", "date"):
            lo, hi = _range_bounds(sel if isinstance(sel, list) else ([] if sel is None else [sel]))
            if control == "date":
                # 单日期 = 两端同一个值，**不编 `=`**：范围才是两端同一条规则（见下）。
                hi = lo
            if lo and hi:
                out.append({**base, "op": "between", "value": [lo, hi]})
            elif lo:
                out.append({**base, "op": ">=", "value": lo})
            elif hi:
                out.append({**base, "op": "<=", "value": hi})
            continue
        # `select` 这一支：单个值编 `=`
        if isinstance(sel, list):
            sel = sel[0] if sel else None
        if sel is None or sel == "":
            continue
        out.append({**base, "op": "=", "value": sel})
    return out


def _range_bounds(vals: list) -> tuple:
    """`["起", "止"]` → 两端。空串 / 缺失 / 超出的元素一律当「这一端不设限」——
    与客户端 `compileFilters` 的开口范围同一口径（那边判的是 `if (lo)`）。"""
    lo = vals[0] if len(vals) > 0 else None
    hi = vals[1] if len(vals) > 1 else None
    return (str(lo) if lo else None, str(hi) if hi else None)


def _in_date_range(v, lo, hi) -> bool:
    """字典里的一个值落不落在 `[lo, hi]` 里。**纯字符串比较，不做日期解析。**

    值与边界都截到前 10 个字符（`YYYY-MM-DD`）再比，复现的是 `query_dsl.filter_term` 里那条
    「日期比较一律按天」：**列表达式截到天**（`CAST(col AS DATE)`，文本日期走 `TRY_CAST`），
    分组的轴则把**边界**截到天（`date_trunc('month', col) >= CAST(? AS DATE)`）。两种编法在这一
    条规则下等价——把时分秒丢掉正好是这件事，而它同时兜住了三条路：DATE 列、TIMESTAMP 列、
    文本存的日期。

    于是 `2024-03-15 08:30` 落进 `<= 2024-03-15`：**上界含当天整天**。这与 DuckDB 逐例一致，
    因为 `_reconcile` 会拿默认值真跑一遍 SQL、与 cube 的归并结果逐行比，对不上就拒绝保存——
    不一致的代价不是「筛得不准」，是**这份报表存不下去**。
    探针与用例见 `test_report_cube.py::test_date_range_matches_duckdb`。

    早先那版按「值有没有时分秒」分两支、给出界补 `T00:00:00`，是为了让字符串比**模拟**
    时间戳比。SQL 那边既然统一按天了，这里做的就是同一个比较本身，模拟那一层必须删掉而不是改。

    NULL 一律落选：DuckDB 里 NULL 参与比较是 UNKNOWN，本来就不入选。

    不覆盖数值列上的范围：`number` 也过 `filter_term` 的 `_RANGE_OPS`，但那种列上 DuckDB
    做的是数值比、这里做的是字符串比，两者不等价。设计器只对日期字段开这两个控件，所以那条路
    走不到；手改 JSON 硬配上去，代价是保存时对账报错、当场被拒，不会静默算出一个错数。
    """
    if v is None:
        return False
    k = str(v)[:10]
    lo = None if lo is None else str(lo)[:10]
    hi = None if hi is None else str(hi)[:10]
    if lo is not None and k < lo:
        return False
    if hi is not None and k > hi:
        return False
    return True


def _shift_months(day: str, months: int) -> str | None:
    """`YYYY-MM-DD` 往前（`months` 为负）或往后挪几个月，**日截到那个月有的最后一天**。

    逐字镜像客户端的 `report-dataset.shiftMonths`（那份是参考实现，两边靠
    `test_report_cube.py` 的同名用例对拍）：3 月 31 日往前一个月是 2 月 28/29 日，不是 3 月 3 日
    ——按天加的话每个月的长度都要各判一次，而「上一期」要的是**同一个位置**，不是一个更晚的日子。

    认不出来（不是日期）回 `None`：调用方据此判定「这条窗挪不动」，整条作废。**不原样返回**——
    原样返回的话一条 `'2024-01'` 这种半截日期会被当成挪成功了，而它比较起来是另一个结果。
    """
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(day))
    if not m:
        return None
    year, month, day_of = int(m.group(1)), int(m.group(2)), int(m.group(3))
    total = year * 12 + (month - 1) + months
    y, mo = total // 12, total % 12 + 1
    last = calendar.monthrange(y, mo)[1]
    return f"{y:04d}-{mo:02d}-{min(day_of, last):02d}"


def _period_shift_months(lo: str, hi: str, mode: str) -> int:
    """这条窗该往前挪几个月。`yoy` 恒 12；`prev` = **窗自己的长度**（首尾各算一个月）。

    **按窗算而不是另存一个粒度字段**：作者把范围拨成一个月，「上一期」就是上个月；拨成一个季度，
    就是上个季度。多一个字段就多一种「窗是季度、粒度写着月」的配法，而那种配法算出来的错数
    （挪错长度）**从数上看不出来**。

    认不出的边界按 1 个月处理（那时整条窗本来也会作废，见 `_shift_months`）。"""
    if mode == "yoy":
        return 12

    def idx(day) -> int | None:
        m = re.match(r"^(\d{4})-(\d{2})", str(day or ""))
        return int(m.group(1)) * 12 + (int(m.group(2)) - 1) if m else None

    a, b = idx(lo), idx(hi)
    if a is None or b is None or b < a:
        return 1
    return b - a + 1


def _allowed(header: dict, cols: dict, view: dict, selection: dict, drill: dict | None = None,
             shift_back: int = 0) -> dict:
    """这一格该看哪些行：把「组件自己的静态过滤」与「报表筛选器的当前选择」都化成
    `{行轴下标: 允许的字典下标集合}`。**筛选到这里就没有「条件」了**——只剩集合运算，
    这正是导出 runtime 不需要查询引擎的原因。

    `drill` 那一段是同一件事的第三种来源：面包屑上的每一级各锁一个取值（§3.3 规则 1）。
    落在哪一列上由**层名**查头部的 `drillGrain` 决定，**不是**拿这台卡片阶梯的下标去数：
    路径按源共享，而 KPI 与跨维度卡片没有（或没有对得上）的阶梯，按名字才收得动——「点华东 →
    KPI 变成华东的数」就是这一条（§3.6）。收窄与「换不换维度」是两件事，后者由 `depth` 管。

    `shift_back` = 把日期那两种控件的**两端一起**往前挪几个月（T8 的对照期）。整条掩码因此是
    「上一期该看哪些行」。它只作用于日期分支：其余控件与面包屑按原样收窄——上一期的「区域 =
    华东」与本期是同一条约束，会跟着时间变的只有日期窗。"""
    allowed = {int(k): set(v) for k, v in view.get("static", {}).items()}
    controls = header.get("filterControl") or {}
    for fid, sel in (selection or {}).items():
        gi = header["filterGrain"].get(fid)
        if gi is None:
            continue
        vals = sel if isinstance(sel, list) else [sel]
        # 空选择 = 「全部」= 不加约束（与客户端 `compileFilters` 同一条口径：多选一个不剩时
        # 编译出来的是空条件，不是「一行都不要」）。不这样对齐的话，同一个界面状态在
        # 设计器里是「不过滤」、导出里是「全部筛掉」，而那正是本方案最怕的那种不一致。
        if not vals or all(v is None or v == "" for v in vals):
            continue
        # 「怎么解释这条选择」全看控件类型：`select`/`multi` 的 `["a"]` 是一个取值，
        # `dateRange` 的同一条是「从 a 开始」，`date` 的是「就是这一天」（两端同一个值，
        # 与 `_compiled_filters` 编出来的 `between [v, v]` 对齐）。类型随 cube 头走
        # （存量 cube 没有这个键，取出来是空字典 → 一律按 select/multi，与从前逐字相同）。
        if controls.get(fid) in ("dateRange", "date"):
            lo, hi = _range_bounds(vals)
            if controls.get(fid) == "date":
                hi = lo
            # 对照期那一趟（T8）：两端**一起**往前挪，窗的长度因此不变（见 `_period_shift_months`）。
            # 只挪一行行的日期值是不行的——3 月 29/30/31 会挤到 2 月 29 上，那是一个看不出来的错数。
            # 挪不动（边界不是日期）就**整条窗作废**：宁可一行都不取，也不要拿半条窗去比。
            if shift_back:
                slo = None if lo is None else _shift_months(lo, -shift_back)
                shi = None if hi is None else _shift_months(hi, -shift_back)
                if (lo is not None and slo is None) or (hi is not None and shi is None):
                    allowed[gi] = set()
                    continue
                lo, hi = slo, shi
            pick = {i for i, v in enumerate(header["grain"][gi]["dict"]) if _in_date_range(v, lo, hi)}
            allowed[gi] = allowed[gi] & pick if gi in allowed else pick
            continue
        seen = {_dict_key(v): i for i, v in enumerate(header["grain"][gi]["dict"])}
        pick = {seen[_dict_key(v)] for v in vals if _dict_key(v) in seen}
        allowed[gi] = allowed[gi] & pick if gi in allowed else pick
    drill_grain = header.get("drillGrain") or {}
    for step in (drill or {}).get("steps") or []:
        gi = drill_grain.get(step.get("dimension"))
        # 这一级不在这份 cube 的行轴上（理论上到不了：层名来自某台卡片的阶梯，那几列一定在行轴上）。
        # 跳过而不是清空——清空是「一行都不要」，那会让一份本来有数的报表整个空掉。
        if gi is None:
            continue
        # 比的是 `str(值)`（§7.2 那条字典下标口径），**不是**上面筛选器那段用的 `_dict_key`：
        # 点击值来自渲染面，那个格子在某些面上只剩**画出来的成品文本**，拿类型标签去比一个也
        # 命中不了。找不到（值不在这一列的字典里）= 一行都不要。
        seen = {str(v): k for k, v in enumerate(header["grain"][gi]["dict"])}
        at = seen.get(str(step.get("value")))
        pick = {at} if at is not None else set()
        allowed[gi] = allowed[gi] & pick if gi in allowed else pick
    return allowed


def _cmp_values(a, b):
    """字典里两个值的大小。**同型比较**（一列里不该出现两种类型），NULL 一律排在最后——
    与 DuckDB 的默认 NULLS LAST 对齐，对账时才比得上。"""
    if a is None or b is None:
        return 0 if a is b else (1 if a is None else -1)
    try:
        return -1 if a < b else (1 if a > b else 0)
    except TypeError:
        a, b = str(a), str(b)
        return -1 if a < b else (1 if a > b else 0)


def reduce_component(header: dict, cols: dict, cid: str, selection: dict | None = None,
                     drill: dict | None = None):
    """cube → 某个组件的输出行（维度在前、度量在后，与 `plan` 的输出列序一致）。

    这就是导出 HTML 里那段 runtime 的**参考实现**：它只做「扁平表上的加法与取极值」，
    不解析任何过滤条件、不生成 SQL、不复制 `query_dsl` 的校验。TS 那份是它的移植，
    两边靠 `test_report_cube.py` 与保存时的对账钉在一起。

    `drill` = `{"depth": j, "steps": [{"dimension": 层名, "value": 取值}, …]}` 加一个可选的
    `"take"`。两件事分开：`depth` 决定**换不换维度**（有效维度换成本卡片阶梯链第 j 级起的
    那几维，§3.3 规则 2），`steps` 是**整条面包屑路径**、由 `_allowed` 按**层名**逐级收窄。
    早先两者合一（按本卡片阶梯的下标收 `depth` 级），于是没阶梯的 KPI 一级都收不了、阶梯
    不同的卡片还会锁到另一列上（值不在那列字典里 → 一行不剩）。
    **深度 0 一律走视图自己的 `dims`**：那时作者摆的视图优先。`take` 是「只要头几个有效维度」
    ——合计 0、小计 1、缺省全要，三处共用同一段归并。
    """
    view = header["components"][cid]
    prims = {p["id"]: p for p in header["prims"]}
    allowed = _allowed(header, cols, view, selection or {}, drill)
    chain = view.get("drill")
    depth = (drill or {}).get("depth") or 0
    on = bool(chain) and depth > 0
    sliced = chain["grain"][depth:] if on else view["dims"]
    sliced_names = chain["names"][depth:] if on else view["dimNames"]
    take = drill.get("take") if (drill or {}).get("take") is not None else len(sliced)
    dims, dim_names, trees = sliced[:take], sliced_names[:take], view["trees"]

    needed: set = set()
    nodes: set = set()
    for t in trees:
        _tree_prims(t, needed, nodes)

    def blank():
        return {pid: (set() if prims[pid]["kind"] == "distinct" else None) for pid in needed}

    def acc(g, r):
        for pid in needed:
            kind = prims[pid]["kind"]
            if kind == "distinct":
                g[pid].add(cols["grain"][prims[pid]["grain"]][r])
                continue
            if kind in ("minval", "maxval"):
                v = header["grain"][prims[pid]["grain"]]["dict"][cols["grain"][prims[pid]["grain"]][r]]
                cur = g[pid]
                if cur is None:
                    g[pid] = ("v", v)
                elif v is not None:
                    c = _cmp_values(v, cur[1])
                    if (kind == "minval" and c < 0) or (kind == "maxval" and c > 0):
                        g[pid] = ("v", v)
                continue
            v = cols["prims"][pid][r]
            if v is None:
                continue
            if kind in ("sum", "count"):
                g[pid] = v if g[pid] is None else g[pid] + v
            elif kind == "min":
                g[pid] = v if g[pid] is None else min(g[pid], v)
            elif kind == "max":
                g[pid] = v if g[pid] is None else max(g[pid], v)

    # --- 根累加器：**同一份可见行、不分组的那个和**，只有 `pct` 用得上 ---
    #
    #  占比的分母是「这份视口里各分组的值加起来」，所以它不是任何一组的数，得另算一遍。
    #  口径必须与 SQL 侧那条 `SUM(...) OVER ()` 逐字对齐：同一个 `allowed` 闸（筛选器选择、
    #  面包屑、卡片自己的过滤都在里面）、同一批行，只是不按维度分桶。两边的差由保存时的
    #  `_reconcile` 逐行对账兜住。
    #
    #  没有 `pct` 时不建——那是一个「行数 × 原语数」的循环，白白多跑一趟。
    root = blank() if "pct" in nodes else None

    # --- 对照期（T8）：同一棵掩码平移一个周期，再归并一次 ---
    #
    #  **窗不在就没有对照**（筛选器空着 = 全部）：「上一期」对「全部时间」没有定义，所以那一列给
    #  空值，而不是退回本期。「退回本期」会把差额算成恒等于 0——一张看着像「这份数据真的持平」
    #  的卡，正是本仓最贵的那类静默错误。
    #
    #  `shift_back` 由**窗自己的长度**定（`_period_shift_months`），不是另存一个粒度字段：
    #  作者把范围拨成一个月，「上一期」就是上个月；拨成一个季度，就是上个季度。
    cvc = view.get("compare")
    # **`base_index` 看的是「有没有配对照」，不是「这条窗挪不挪得动」**：后者为假时那一列要走
    # 空桶（None），而不是落回本期——退回本期等于把差额算成恒 0（见上面那段）。
    base_index = int(cvc["on"]) if cvc else -1
    base_on = False
    shift_back = 0
    if cvc:
        raw = (selection or {}).get(cvc.get("filter"))
        vals = raw if isinstance(raw, list) else ([] if raw is None else [raw])
        # **两端都得有**才算一条窗。「2024 年起」这种只填一端的，挪完还是开着、还叠在本期上面
        # ——那时对照里装着本期自己，差额差不多是**反号**的。所以那种窗一律当作「没有对照」，
        # 让那一列空着：读者看到空格会去问，看到一个反号的数不会。
        lo = str(vals[0]) if len(vals) > 0 and vals[0] else None
        hi = str(vals[1]) if len(vals) > 1 and vals[1] else None
        if lo is not None and hi is not None:
            base_on = True
            shift_back = _period_shift_months(lo, hi, cvc.get("mode") or "prev")
    base_allowed = _allowed(header, cols, view, selection or {}, drill, shift_back) if base_on else None

    # 掩码只管「哪些行算上一期」，桶键还是那些行**自己的**日期取值。按区域分组的卡无所谓，
    # 但**按日期分组的卡**（「按月看销售额」）上一期的键是 `2025-12-01`、本期是 `2026-01-01`，
    # 两边永远对不上——对照那一列会整列空着，而它跟「上一期真的没有数据」长得一模一样。
    # 所以这一条轴上的键要往**前**拨回本期：拨的只是键的名字，一天的数据都不动。
    #
    # **方向不能反**（把本期的行往后拨）：往后拨要拿本期的行去凑一个可能不存在的日期
    # （1 月 31 日往后一个月是几号？），是有损的；往前拨永远落在真有数据的那一天上。
    # 月份数就是掩码那个 `shift_back`——**两者必须是同一个数**，不然键对上了行没对上。
    #
    # 行块里存的是**字典下标**不是取值（`cols["grain"][gi][r]`），而桶键也是下标（见上面
    # `groups` 那行）——所以要拿取值去拨、再查回本期的下标。拨完那个取值在本期字典里没有，
    # 就是「这一格本期没有对应」，这一行整个不进对照。
    #
    # 查回下标时键按**天**取（前 10 个字符）：`_shift_months` 只认前 10 个字符、`_allowed`
    # 那条日期比较也只比到天，这里跟它们同一条口径。字典里存的是 `_jsonable` 过的原值，
    # TIMESTAMP 列会是 `2024-01-15T00:00:00` 这种带时分的串，截到天两边才对得上。
    shift_set = ({i for i, gi in enumerate(dims)
                  if (header["grain"][gi].get("type") or "") == "date"}
                 if base_on else set())
    shift_seen = {dims[i]: {str(v)[:10]: k for k, v in enumerate(header["grain"][dims[i]]["dict"])
                            if v is not None}
                  for i in shift_set}

    # 对照那一趟要**自己那个**根：占比类的指标，对照值是「上一期的占比」，分母是上一期的总计。
    # 拿本期的总计去除它，得到的是一个谁也不认识的数。
    base_root = blank() if (root is not None and cvc) else None
    # 对照那一趟的分桶。**开着就在这一趟里一起攒**：同一批行只是过两套闸，分两趟扫等于把每行的
    # 原语读两遍，而这份行块可能上百万行。桶按需建：这一行可能排在「本期也有它的那一行」前面。
    base_groups: dict[tuple, dict] = {}

    groups: dict[tuple, dict] = {}
    for r in range(cols["rowCount"]):
        visible = not any(cols["grain"][gi][r] not in s for gi, s in allowed.items())
        if visible:
            key = tuple(cols["grain"][gi][r] for gi in dims)
            g = groups.get(key)
            if g is None:
                g = groups[key] = blank()
            acc(g, r)
            if root is not None:
                acc(root, r)
        # 本期看不见的这一行，**对照那一趟仍可能看得见**：两条窗各管各的。所以这里不能顺手
        # `continue` 掉——上一期有、本期没有的组合，正是「去年这个月有、今年没了」。
        if base_allowed is None:
            continue
        if any(cols["grain"][gi][r] not in s for gi, s in base_allowed.items()):
            continue
        if not shift_set:
            bkey = tuple(cols["grain"][gi][r] for gi in dims)
        else:
            parts, miss = [], False
            for i, gi in enumerate(dims):
                v = cols["grain"][gi][r]
                if i in shift_set:
                    moved = _shift_months(header["grain"][gi]["dict"][v], shift_back)
                    v = shift_seen[gi].get(str(moved)[:10]) if moved is not None else None
                    if v is None:
                        miss = True
                        break
                parts.append(v)
            if miss:
                continue
            bkey = tuple(parts)
        bg = base_groups.get(bkey)
        if bg is None:
            bg = base_groups[bkey] = blank()
        acc(bg, r)
        if base_root is not None:
            acc(base_root, r)

    # `rt` = 这一棵树算 `pct` 时该拿哪个根累加器：本期那几棵走本期的、对照那棵走对照的
    # （见上面 `base_root` 那段）。递归里一路带着它，不然一棵 `pct` 树的下半截会摸回本期的分母。
    def resolve(tree, g, rt):
        if "div" in tree:
            a, b = resolve(tree["div"][0], g, rt), resolve(tree["div"][1], g, rt)
            if a is None or b is None or b == 0:
                return None
            return a / b
        if "sub" in tree:
            a, b = resolve(tree["sub"][0], g, rt), resolve(tree["sub"][1], g, rt)
            # 缺一边就是算不出来（与 SQL 侧同款：减法**不套 COALESCE**，那会把「这行没数据」
            # 画成一个 0——编数）
            if a is None or b is None:
                return None
            return a - b
        if "add" in tree:
            a, b = resolve(tree["add"][0], g, rt), resolve(tree["add"][1], g, rt)
            # 与减同一口径：**缺一边就是算不出来**（`0` 兜底会把「这行没数据」画成一个 0）
            if a is None or b is None:
                return None
            return a + b
        if "mul" in tree:
            a, b = resolve(tree["mul"][0], g, rt), resolve(tree["mul"][1], g, rt)
            # 同上。注意这里是**乘**不是加：两边各自归并之后再相乘，所以不可加也不影响它
            # （不可加说的是「分组的乘积加起来 ≠ 合计」，不是说它算不出来）。
            if a is None or b is None:
                return None
            return a * b
        if "pct" in tree:
            sub = tree["pct"][0]
            # 分母走 `rt`：与分子同一套归并，只是换了一个累加桶（见上面「根累加器」）。
            # 总计是 0 或算不出来时给 None，与 SQL 侧的 `NULLIF(…, 0)` 同一口径——0/0 不该
            # 画成 0%。
            a, total = resolve(sub, g, rt), resolve(sub, rt, rt)
            if a is None or total is None or total == 0:
                return None
            return a / total
        pid = tree["prim"]
        kind = prims[pid]["kind"]
        v = g.get(pid)
        # `v` 为空只可能是**对照那一趟的空桶**（本期每一组至少有它自己那一行）。数与 `sum` 那边
        # 同一口径：一组一行都没有就是「没这个数」，不是 0。
        if kind == "distinct":
            return float(len(v)) if v else None
        if kind in ("minval", "maxval"):
            return v[1] if v else None
        return v

    # 对照那一趟的**空桶**：某一组在本期有、在上一期一行都没有时拿它去解析（解出来是 None）。
    # 窗整个没设时也走它。全程共用一份——`resolve` 只读不写，攒值的只有 `acc`，而它从不碰它。
    empty_bucket = blank() if cvc else None

    out = []
    for key, g in groups.items():
        row = [header["grain"][gi]["dict"][key[i]] for i, gi in enumerate(dims)]
        for i, t in enumerate(trees):
            if i == base_index:
                bg = base_groups.get(key)
                # `.get` 回来的可能是**空字典**（这一组在本期有、上一期一行都没有），所以判的是
                # `is None` 而不是真假——空字典是「一个数都没有」，与 `empty_bucket` 等价，但
                # 走真值判断会把它换成另一个空桶，白建一份。
                row.append(resolve(t, empty_bucket if bg is None else bg, base_root))
            else:
                row.append(resolve(t, g, root))
        out.append(row)

    pos = {}
    # 用**有效**维度名：排序字段按名字找列，钻过之后原来的维度名已经不在输出里（找不到就跳过，
    # 正是规则 3 要的效果）。度量名不随下钻变，位置却随有效维度个数整体前移，所以两者一起排。
    for i, name in enumerate(dim_names + view["measures"]):
        pos.setdefault(name, i)

    def key_at(row, i, direction):
        v = row[i]
        # NULL 一律排最后（与 DuckDB 的默认 NULLS LAST 对齐），且元组里不能混类型——
        # 数值与文本各占一条通道，比较时才不会 TypeError。
        if v is None:
            return (1, 0.0, "")
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return (0, v, "")
        return (0, 0.0, str(v))

    # 从最后一个排序字段往前**倒着**做稳定排序：每一步都把「方向」交给 reverse 处理，
    # 前面排好的次序在后面几步里被稳定地保留住（这就是多关键字排序的标准做法）。
    for field, direction in reversed(view["sort"]):
        i = pos.get(field)
        if i is not None:
            out.sort(key=lambda row, i=i, d=direction: key_at(row, i, d),
                     reverse=(direction == "desc"))
    return out[: view["limit"]]


# 迷你趋势取末几期（T9）。**两个数在 TS 那份（`report-dataset.sparkSeries`）里逐字重写了一遍**
# ——那边要整段内联进产物、连模块常量都碰不得，所以只能就地写死。改一处就得改另一处，
# 两边各有一条用例钉着这个数（见 `report-dataset.spec.ts` 那一族与 `test_report_cube.py`
# 的 `test_spark_takes_the_last_points`）。
SPARK_POINTS = 12


def spark_series(header: dict, cols: dict, cid: str, selection: dict | None = None,
                 drill: dict | None = None):
    """KPI 的迷你趋势 → `[[日期, 取值], …]`（按期**升序**、只留末 `points` 期）。

    这就是「同一张卡按日期粒度再归并一次」：换掉视图的 `dims`/`dimNames`（换成 `spark` 那一段
    里的日期轴），其余（树、静态过滤、面包屑）**原样沿用**——所以「钻到华东」之后这条线
    也是华东的，与那张卡上的数同一个口径。

    三件**刻意不换**的东西：
    - **只留头一棵树**（`measures[0]`）：迷你趋势画的是这张卡上那个数。开着同期对照时视图里
      有第二棵树（平移过的那份），它在这儿不该出现——那是一条对照序列，不是趋势。
    - **不带 `compare`**：`reduce_component` 见到 `compare` 就会多攒一趟平移掩码。
    - **`sort` 自己给**：按日期轴升序。**必须给**——不写的话输出次序是「行在 cube 里出现的
      次序」（grain 列位置的字典序），而这条日期轴未必是第 0 列，于是「末 N 期」会取到
      一段既不连续也不在末尾的桶（例如按区域排完序之后各区域的同一个月挨在一起）。
      取末 N 期更是只有在升序排完才有意义。
    """
    view = header["components"].get(cid) or {}
    cfg = view.get("spark")
    if not cfg or not view.get("trees"):
        return []
    dims = list(cfg.get("dims") or [])
    names = list(cfg.get("dimNames") or [])
    if not dims or not names:
        return []
    points = cfg.get("points")
    points = SPARK_POINTS if points is None else int(points)
    sliced = {
        "dims": dims,
        "dimNames": names,
        "measures": view["measures"][:1],
        "trees": view["trees"][:1],
        # `static`（**不是** `staticValues`）：进头部的视图里静态过滤已经是「允许哪些字典下标」
        # 那副样子（`build_cube` 第 7 步改的名），`reduce_component` 读的也正是它。
        "static": view.get("static") or {},
        # `limit` 给一个**不裁**的值：末 N 期是排序**之后**才切的那一刀，交给 `limit` 去切
        # 只会切掉最早的那几期（它切的是排序前的输出），得到"最末 N 期"的反面。
        "sort": [[names[0], "asc"]],
        "limit": 2 ** 53 - 1,
    }
    # 头与 `components` 都拷一份再改：调用方（画布每次重画、产物每次拨筛选）还要拿原来那份去
    # 归并明细。`drill` 原样传下去——收窄按面包屑路径走，与这张卡上那个数同一条。
    temp = dict(header)
    comps = dict(header["components"])
    comps[cid] = sliced
    temp["components"] = comps
    rows = reduce_component(temp, cols, cid, selection or {}, drill)
    return rows[-points:] if points > 0 else []



# ---------------------------------------------------------------------------
# 对账
# ---------------------------------------------------------------------------

def _reconcile(report, model, profile, con, header, cols):
    """runtime 的归并结果 vs 直接跑一遍 DSL —— **逐行**比，不一致就拒绝保存。

    预览走 DuckDB、导出走 cube 是本方案里唯一一处「同一个东西两条路」。这条接缝没法用测试
    封死（报表是用户随时在改的），只能每次生成时对一次：真对不上，宁可当场存不下去，
    也不要让用户拿着两份不一样数字的文件去发给人。

    容差是相对 1e-9：浮点求和的顺序变了，末位差几位是正常的，不算「不一致」。
    """
    selection = _default_selection(report)
    merged = _compiled_filters(report, selection)
    # **只对深度 0 对账**（§7.2）：产物里烘的那些行就是深度 0，阶梯各层是它按字典下标
    # 收窄出来的——同一份 grain、同一份字典，只是看得见的行少一些。钻过之后的那些层由
    # `test_report_cube` 里那族「逐层与直查逐行相同」的用例钉住，对账这边的负担一个字节都没加。
    #
    # **名单与 header 同一份**（`_cube_components`）：明细卡不在 header 里，`reduce_component`
    # 拿它的 id 去找视图只会 `KeyError`。明细卡本来也没有「归并结果」可与直查比——它不走聚合。
    #
    # **`topN` / `having`（A3）不在这一趟里**：它们被照抄在视图上（`_grain_pass` 第 4b 步），
    # 而实现只有归并层那一份 JS（`report-dataset.reduceComponent`）——这一份 python 的
    # `reduce_component` 读了视图也不认那两个键，于是**比的就是算子之前的那一份**。
    # 这是**有意**的，理由与上面「对照那一列不参与这一趟」同一条：直查那条 SQL 里没有这两个
    # 算子、也不该有（它们必须留在归并层：SQL 里取前 N 是「按全量取前 N 组」，读者拨了筛选器
    # 之后还是那 N 组——看着正常、口径是错的）。硬要为了比它而在这儿把同一套次序规则再实现
    # 一遍，等于把被测的逻辑抄进判据里。两个算子自己的判据在 `report-dataset.spec.ts`
    # （掩码一变前 N 跟着变 / 先筛后取 / 同分按 grain 字典序）。
    for cid, query, path, _levels, _comp in _cube_components(report):
        probe = dict(query)
        if merged:
            probe["filters"] = list(query.get("filters") or []) + merged
        p = plan(probe, model, profile)
        if "errors" in p:
            return {"ok": False, "category": "CUBE_UNAVAILABLE", "errors": p["errors"],
                    "message": "对账时发现报表筛选器与组件查询合不拢"}
        try:
            direct = [[_jsonable(v) for v in row]
                      for row in con.execute(p["sql"], p["params"]).fetchall()]
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "category": "CUBE_UNAVAILABLE",
                    "message": f"对账时直查失败：{e}"}
        mine = [[_jsonable(v) for v in row] for row in reduce_component(header, cols, cid, selection)]
        # **对照那一列不参与这一趟比**（T8）：它不是「另一条取数路」的结果，而是同一套归并在
        # 另一条窗上的重跑——直查那条 SQL 里没有这一列，也**不该**有（它是 cube 头里那段
        # `compare` 才有的东西，预览那条路压根不认识它）。
        #
        # 它自己的判据在 `test_report_cube.py`：拿一份「上一期真有数据」的样本，用一条手写的
        # 平移窗口 SQL 当 oracle 逐行对。在这儿为了比它而把日期轴再平移一次，等于把被测的那段
        # 逻辑抄进判据里——抄错了会跟着一起错，那比不判还坏。
        view = header["components"][cid]
        if view.get("compare"):
            base_at = len(view.get("dimNames") or []) + int(view["compare"]["on"])
            mine = [row[:base_at] + row[base_at + 1:] for row in mine]
        if not _same_rows(direct, mine):
            return {"ok": False, "category": "CUBE_UNAVAILABLE", "component": cid, "path": path,
                    "message": "物化数据与直接查询的结果对不上，已拦下（不能给你一份数字不一致的报表）"}
    return None


def _same_rows(a: list, b: list) -> bool:
    if len(a) != len(b):
        return False
    for ra, rb in zip(a, b):
        if len(ra) != len(rb):
            return False
        for x, y in zip(ra, rb):
            if not _same_value(x, y):
                return False
    return True


def _same_value(x, y) -> bool:
    if x is None or y is None:
        return x is None and y is None
    if isinstance(x, bool) or isinstance(y, bool):
        return x == y
    if isinstance(x, (int, float)) and isinstance(y, (int, float)):
        return math.isclose(float(x), float(y), rel_tol=1e-9, abs_tol=1e-9)
    return x == y


# ---------------------------------------------------------------------------
# 命令
# ---------------------------------------------------------------------------

def report_cube(req: dict) -> dict:
    """`report-cube`：保存时把每份源各自物化成一份 cube（一份 `.dataset` 装 N 份）。

    **不落盘**（与 `report_save` 同一条规矩）：字节回给客户端，由它按项目文件的规矩写进
    项目树——这样重命名/移动/分享/备份那套现成机制一个字都不用改。

    **多源为什么在这里循环、不交给客户端**：「这份源建不出来该不该拒存」取决于那条筛选器在
    别的源里还筛不筛得着——那是语义层的事（要模型才能判），客户端看不见。逐源降级与
    「某条筛选器一份源都没筛着就整份拒存」两条判断都得在这儿做。

    请求：
      - 新：`sources: [{"sourceId": …, "datasetId": … | "sourcePath": …}, …]`（每份源各指各的）
      - 旧：只给顶层 `datasetId`/`sourcePath`，没有 `sources`——那是与 sidecar 同期发布的
        客户端发的，当成一份源，响应也照旧把那一份平铺在顶层。
    响应：`{ok, cubes: {源 id: {data, dataHash, rowCount, bytes}}, frozen: {源 id: 理由},
    filterScope: {筛选器 id: [源 id…]}}`。
    """
    if duckdb is None:
        return _err("DUCKDB_MISSING", "bundled python 里没有 duckdb，需重建运行时")

    report = req.get("report") or {}
    asked = req.get("sources")
    legacy = not isinstance(asked, list) or not asked
    if legacy:
        asked = [{"sourceId": None, "datasetId": req.get("datasetId"),
                  "sourcePath": req.get("sourcePath")}]

    ids = _source_ids(report)
    first_id = ids[0] if ids else None
    n_sources = len(ids) or len(asked)

    cubes: dict[str, dict] = {}
    frozen: dict[str, str] = {}
    scope: dict[str, list[str]] = {}
    total = 0
    for r in asked:
        if not isinstance(r, dict) or (not legacy and not r.get("sourceId")):
            return _err("ARG_INVALID", "sources 里每一项要写 sourceId（= dataSources[].id）")
        sid = r.get("sourceId") or first_id or "source"

        pre = _existing_dataset({"projectId": req.get("projectId"),
                                 "datasetId": r.get("datasetId"),
                                 "sourcePath": r.get("sourcePath")})
        if isinstance(pre, dict):
            return pre
        project_id, dataset_id, ddir = pre
        profile, model = ensure_model(project_id, dataset_id, ddir)
        if profile is None or model is None:
            return _err("PROFILE_MISSING", "画像生成失败，无法物化数据")

        src = next((s for s in (report.get("dataSources") or [])
                    if isinstance(s, dict) and s.get("id") == sid), None)
        sheet = (src or {}).get("sheet")
        sub_model, sub_profile = for_source(model, profile, sheet)
        if sub_model is None:
            frozen[sid] = f"这份数据集里没有 sheet「{sheet}」"
            continue

        with _dataset_lock(f"{project_id}/{dataset_id}"):
            con = duckdb.connect(str(ddir / "data.duckdb"), read_only=True)
            try:
                # 这条源声明了关联（`dataSources[].join`，一条或一条链）就先把它变成一张临时视图，
                # 再谈物化。**在这条连接上、在 `build_cube` 之前**：视图按连接活，cube 的 SQL 读的
                # 正是 `sheet_model["tableName"]`（= 最后那一步的视图名），所以这一步的位置就是全部。
                # 建不出来（关联表不在、列名写错、关联后行数超上限）是**硬错**，不降级成 frozen：
                # 那是这份定义坏了，不是「这一份源暂时物化不了」——真放到产物里，用户看到的是
                # 一份说得通的旧数字，比报错坏得多。
                joined = apply_join(con, project_id, ddir, src or {},
                                    sub_model, sub_profile)
                if isinstance(joined, dict):
                    return joined
                sub_model, sub_profile = joined
                got = build_cube(_slice_for_source(report, sid, first_id, n_sources,
                                                   sub_model, sub_profile),
                                 sub_model, sub_profile, con)
            except Exception as e:  # noqa: BLE001
                return _err("CUBE_FAILED", f"物化数据生成失败: {e}")
            finally:
                con.close()

        # 报表本身有误（组件查询编译不过）是**整份**的事，不是这一份源的——照旧整份拒掉。
        # 其余 `ok:False` 都是「有筛选器却建不出」，在这一份源上降级，交给下面的全局闸。
        if got.get("ok") is False and got.get("category") == "REPORT_INVALID":
            return got
        if got.get("ok") is False or got.get("skipped"):
            frozen[sid] = got.get("message") or got.get("reason") or "这一份源建不出物化数据"
            continue
        cubes[sid] = {k: got.get(k) for k in ("data", "dataHash", "rowCount", "bytes")}
        total += got.get("bytes") or 0
        for fid in got.get("filterIds") or []:
            scope.setdefault(fid, []).append(sid)

    # --- 全局闸（A3）：**降级的那一份源上配着「前 N」/「指标筛选」** → 整份拒存 ---
    gate = _measure_filter_gate(report, frozen)
    if gate:
        return gate

    # --- 全局闸：一条筛选器在所有**没降级**的源里都筛不着，产物里就是一条拨了没反应的控件。
    #     单源文档下这条精确退化成本来的行为（那一份建不出 + 有筛选器 → 拒存），
    #     而且用的是 `_skip` 同一句话，错误文案一字不改。
    for f in report.get("filters") or []:
        if not isinstance(f, dict) or not f.get("id") or f["id"] in scope:
            continue
        name = f.get("label") or f.get("field") or f["id"]
        where = "、".join(frozen) if frozen else "任何一份源"
        why = next(iter(frozen.values()), "它一份源都没筛着")
        return _skip(report, "NO_FILTER_SOURCE",
                     f"筛选器「{name}」在{where}里都筛不着（{why}）")

    if total > MAX_CUBE_TOTAL_BYTES:
        detail = "；".join(
            f"「{k}」{v.get('rowCount')} 行 / {round((v.get('bytes') or 0) / 1048576, 1)}MB"
            for k, v in cubes.items())
        return _skip(report, "TOTAL_TOO_LARGE",
                     f"物化数据合计 {round(total / 1048576, 1)}MB、超过 "
                     f"{MAX_CUBE_TOTAL_BYTES // 1048576}MB 上限（{detail}）")

    out: dict = {"ok": True, "cubes": cubes, "frozen": frozen, "filterScope": scope}
    if legacy:
        out.update(cubes.get(first_id or "source") or {})
        if not cubes:
            out["skipped"] = "FROZEN"
            out["message"] = next(iter(frozen.values()), "没有可物化的数据")
    return out
