"""报表级虚拟源：把 `dataSources[].join` 变成一张可查的**临时视图**。

设计见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §4 的 A1（一条关联）与 §21（一条链）。三条要点：

1. **一份源 = 一张表 + 可选一条关联链**。关联的结果不是新数据集、不是宽表，而是这一份源
   **当场**变成一张视图；卡片照旧 `data.source` 指向这份源，作者视角里它就是第三张表。
   **链是一步一步接上去的**（2026-09-26 起）：`join` 写成数组时按顺序依次 JOIN，第 k 步的左表
   是第 k−1 步之后的那张视图——于是第 2 步的关联键可以吃第 1 步带进来的列（`客户·地区ID`），
   那正是「订单 ↔ 客户 ↔ 区域」这条链的意思。`join` 写成**对象**（2026-09-26 之前的写法、
   存量报表就是这样）仍然是「一条」。两种形状由 `joins_of` 归一，所以四个调用点一个字都不用改。
2. **不落盘**。join 是文档里的东西，改一次就得重算一次；落盘会多出一份必须与文档同步的状态，
   而它同步失败的样子是「查出来的数还是上一版关联的」——静默错。临时视图**按连接活**，
   所以每条连接都要重造一遍：这不是补丁，是这个形态的性质。
3. **一个实现、四处调用**（`report_cube` 的逐源循环 / `datasets.dataset_inspect` /
   `query_dsl.dataset_query` / `report_schema.report_save`）。少一处就是「屏幕上有、导出没有」
   的孪生形态；写在任一处都会让另外三处抄一遍——那是这仓反复吃的亏。

**下游一个字都不用改**：`for_source` 把 `sheets` 收窄成一张之后，`plan` / `build_cube` /
`_reconcile` 认的都是「一份源 = 一张表」。这里把视图的 `tableName` 塞进那份收窄好的模型，
全 sidecar 仅有的两个物理出口（`query_dsl.py` 的 `FROM {sheet_model['tableName']}` 与
`report_cube` 的 `table = _q(sheet_model["tableName"])`）就都指向了关联的结果。

**列名冲突这条在协议上定死了**（见 A1.1）：右表的列一律带 `<右表名>·` 前缀进视图，
左表列名一个不动——所以这份源上已有的卡片查询（按左表列名写的）一字不改仍然有效。
`on[].right` 写的是**右表的物理列名**（不带前缀），前缀只加在视图的列名上。
"""

import hashlib
import json

from office_service import semantic
from office_service.datasets import _err, _existing_dataset, _profile_sheet, _q, SHEETS_TABLE

#: 关联后行数上限。**不复用 `datasets.MAX_ROW_LIMIT`（10000）**：那个是「一次查询吐多少行」的闸，
#: 不是「一张表有多少行」的闸——两张各 1 万行的表做一次 1:N 关联出 3 万行，是一份完全正常的报表，
#: 用 10000 拒掉它会把合法用法挡在门外。真正的成本发生在**预聚合**（`build_cube` 要对整张表按
#: grain 聚合），20 万行是那件事开始吃力的量级。
MAX_JOIN_ROWS = 200000

#: **条数不设上限**（2026-09-26 用户拍：「不限制关联数」）。这里从前有一个上限常量（= 2，链上 3 张表），
#: 那是 §21 当初「界面上讲不讲得清」的妥协。留一个数就必然要在 client 里再抄一份镜像，两边一漂就是
#: 「界面说可以、保存被拒」，而屏幕上一切正常——这件事真正的闸从头到尾都是上面那个**行数**
#: （`_apply_step` 逐步判，链再长也过不了那一关），所以条数不必再管。那个常量与它那个错误码在
#: `report_schema.py` 里也一并没了（`report-join-chain.spec.ts` 钉着「两个文件里都不许再出现」——
#: 所以这里连名字都不写）。
#: `chain_error` 那两条自洽规则照旧：同一张表在一条链上只许出现一次（那才是真正走不通的形状）。

#: 关联方式只有两档。`right`（换个主表）让用户换一下主表就行，不值得为此多一套几何；
#: `full` 在报表语境里只会造出一组说不清的 NULL 归到「（空）」里。
JOIN_TYPES = ("left", "inner")

#: 右表列进视图时的前缀分隔符。与多 sheet 源的显示惯例一致（`订单·数据`）。
JOIN_SEP = "·"

#: ATTACH 进来的右库别名前缀，**按挂进来的次序取**（`sp_j0` = 这一条链上第一本挂进来的库）：
#: 一条链上可能有第二、三本库，一个固定别名装不下。**一本库只挂一次**——账记在 `apply_join` 的
#: `quals` 上（主表自己那本用空前缀），同一个工作簿的第二张 sheet 复用第一笔（DuckDB 不许
#: 同一个文件挂两个名字），而同一个 (datasetId, sheet) 不会在链上出现两次（`chain_error`）。
ATTACH_ALIAS = "sp_j"


def joins_of(source) -> list:
    """这份源声明的**那一串**关联（0 条 / 1 条 / 任意多条）。

    `join` 写成对象 = 一条（2026-09-26 之前的写法，存量报表就是这样）；写成数组 = 一条链，
    **按数组顺序依次接上去**。两种形状在这里归一——四个调用点拿到的仍是「一份源」，所以
    `report_cube` 的逐源循环 / `datasets.dataset_inspect` / `query_dsl.dataset_query` /
    `report_schema.report_save` 一处都不用改（改在这里是刻意的：那条纪律是「一个实现、四处调用」，
    形状多一种不该变成四个 if）。

    **形状不在这里判**（同从前那条）：这里只回答「有哪几条」，因为两个调用方要的东西不同——
    `report_schema._validate_join` 判形状（面向作者，带 `path`），而 `dataset_inspect` /
    `dataset_query` 喂进来的是**界面上还没落盘**的候选关联，它没经过任何一道校验，由 `apply_join`
    的 `_shape_error` 兜（同一套规则，措辞不面向作者）。所以数组里不是对象的那几项在这里**不算
    一条**：那种东西连「一条关联」都不是。
    """
    if not isinstance(source, dict):
        return []
    j = source.get("join")
    if isinstance(j, dict):
        return [j]
    if isinstance(j, list):
        return [x for x in j if isinstance(x, dict)]
    return []


def join_view_name(source_id: str, joins) -> str:
    """`sp_join_<hash>`。**哈希只吃这条链的内容**（每步的 with + on + type，按顺序），不吃
    `source_id`——同一个关联在两次调用里拿到同一个视图名，日志与报错因此可读（临时视图是按连接
    活的，重名不会撞；`source_id` 收在签名里是为了调用点的可读性与将来的报错定位）。

    `joins` 传的是 `joins_of` 归一之后的那一串（不是 `source["join"]` 的原始形状）：对象写法与
    单元素数组写法是同一件事，名字也该是同一个。**顺序进哈希**：A↔B↔C 与 A↔C↔B 是两条不同的链。
    """
    body = json.dumps(list(joins), ensure_ascii=False, sort_keys=True)
    digest = hashlib.sha256(body.encode("utf-8")).hexdigest()[:12]
    return f"sp_join_{digest}"


def _join_err(code: str, msg: str, **extra) -> dict:
    """`apply_join` 的失败体：**既是 `_err` 体，也是一条校验错误**。

    四个调用点对它的用法不一样：cube / inspect / query 直接把它当返回值（它们本来就是 `_err`
    那套），而 `report_save` 要把它抬成 `errors[]` 里的一条（`path` 由它补——只有它知道这是
    第几份源）。所以除了 `_err` 的 `category`/`markdown`，这里还带上 `code` 与 `message`：
    少了这两个键，保存时那条错就退化成一句没有位置的 `ok: False`。
    """
    return {**_err(code, msg, **extra), "code": code, "message": msg}


def _shape_error(join: dict) -> str | None:
    """形状闸。`report_save` 那条路已经由 `_validate_join` 判过一遍（同一套规则），
    这里再判一次是给 `dataset_inspect` / `dataset_query` 用的——它们吃的是界面上**还没保存**的
    候选关联。**两处判的不是两件事**：这里只说「跑不动」，措辞不面向作者（不写 path）。
    """
    w = join.get("with")
    if not isinstance(w, dict):
        return "with 要写 {datasetId, sheet}（关联哪张表）"
    if not isinstance(w.get("datasetId"), str) or not w["datasetId"].strip():
        return "with.datasetId 要写非空字符串"
    if not isinstance(w.get("sheet"), str) or not w["sheet"].strip():
        return "with.sheet 要写非空字符串（关联那张表的表名）"
    on = join.get("on")
    if not isinstance(on, list) or not on:
        return "on 要写非空的关联键数组（[{left, right}]）"
    for i, pair in enumerate(on):
        if not isinstance(pair, dict) or not isinstance(pair.get("left"), str) or not pair["left"].strip() \
                or not isinstance(pair.get("right"), str) or not pair["right"].strip():
            return f"on[{i}] 要写 {{left, right}} 两个非空列名"
    if join.get("type") not in JOIN_TYPES:
        return "关联方式只能是 left（左连接）/ inner（内连接）"
    return None


def chain_error(joins: list, main=None) -> str | None:
    """**整条链**上的自洽规则（与 `_shape_error` 同族，只是它看的是全链）：

    **同一个 (datasetId, sheet) 在一条链上只许出现一次**。`main` 是主表那一对
    `(datasetId, sheet)`，也参与比对（`订单 ↔ 订单` 这种同表自连同样拒掉）；主表还不确定
    （`sheet` 没写、或存量源没有 `datasetId`）时给 `None`，那就不比它。

    为什么拒掉而不是想办法放行：「同一张表挂两次」在 BI 里是有正经用法的（订单挂两次员工表：
    销售员、审核员），但那要求右表的列名前缀能区分两次（`员工·姓名` / `员工2·姓名`），是**另一套
    命名规则**（一期没有用户要过）。而放行的代价是当场撞出一对同名列——之后每一处 `SELECT *`
    都是歧义。**说清楚比让它错下去好**，所以这里单开一个码。

    只在 `with` 是对象时比（形状本身由 `_shape_error` 判，两处判的不是一件事）。
    """
    seen: dict = {}
    if isinstance(main, tuple) and all(main):
        seen[main] = "主表"
    for i, j in enumerate(joins):
        w = j.get("with") if isinstance(j, dict) else None
        if not isinstance(w, dict):
            continue
        key = (w.get("datasetId"), w.get("sheet"))
        if key in seen:
            return (f"第 {i + 1} 条关联的「{w.get('sheet')}」在链上出现了两次"
                    f"（{seen[key]}已经是它）")
        seen[key] = f"第 {i + 1} 条关联"
    return None


def _table_of(con, qual: str, sheet: str) -> str | None:
    """sheet 名 → 物理表名。表名可能带 `_2` 后缀（sheet 重名去重），所以不能拿 sheet 名当表名。

    `qual` 是库前缀（`sp_j.` 或空串）。走**已经打开的那条连接**：ATTACH 进来的那一份本来就在
    这条连接上，另开一条去读同一个库没必要。登记表读不到（很老的数据集）就按「表名 = sheet 名」
    兜底——与 `datasets._sheet_tables` 同款回落。
    """
    try:
        rows = con.execute(f"SELECT name, table_name FROM {qual}{_q(SHEETS_TABLE)}").fetchall()
    except Exception:  # noqa: BLE001
        return sheet
    return {n: t for n, t in rows}.get(sheet)


def _columns_of(con, qual: str, table: str) -> list[str]:
    """一张表的物理列名（顺序即 DESCRIBE 的顺序）。视图与表同样 DESCRIBE 得动。"""
    return [r[0] for r in con.execute(f"DESCRIBE {qual}{_q(table)}").fetchall()]


def apply_join(con, project_id: str, own_ddir, source: dict,
               sub_model: dict, sub_profile: dict):
    """在**已经打开的这条连接上**把这条链造出来，然后换掉 `sub_model` / `sub_profile` 的 `sheets`。

    成功 → `(sub_model, sub_profile)`（一条关联都没有时**原样返回那两个对象**，逐字段不变）；
    失败 → `_join_err(...)` 形状的 dict。调用点拿 `isinstance(got, dict)` 判。

    `sub_model` / `sub_profile` 是**已经收窄到一张表**的那一份（`query_dsl.for_source` 的结果）：
    左表是哪一张由它说了算，而最后那张视图的表名就接在它的 `tableName` 位置上。

    **逐步接**：第 0 步的左表是主表那张物理表，第 k 步的左表是第 k−1 步之后的那张视图（`_apply_step`
    一步步交回来）。列的账本 `left_cols` 同样逐步长——第 2 步的关联键因此可以吃第 1 步带进来的列。
    """
    joins = joins_of(source)
    if not joins:
        return sub_model, sub_profile

    for i, join in enumerate(joins):
        bad = _shape_error(join)
        if bad:
            return _join_err("BAD_JOIN", f"第 {i + 1} 条关联写错了：{bad}")
    if not isinstance(sub_model, dict) or not isinstance(sub_profile, dict):
        return _join_err("BAD_JOIN", "这份源没有可用的语义模型，关联无从谈起")

    sheet = (source or {}).get("sheet")
    if not isinstance(sheet, str) or not sheet.strip():
        # 关联必须先说清「主表是哪一张」：整份数据集交给 plan 那条老路（`sheet` 缺省）下，
        # 「左表」是没有定义的——收窄前模型里躺着好几张表。
        return _join_err("BAD_JOIN", "关联源要写明主表（dataSources[].sheet）")

    sheets = sub_model.get("sheets") or []
    if len(sheets) != 1:
        return _join_err("BAD_JOIN", f"主表「{sheet}」不在这个数据集里")

    dup = chain_error(joins, ((source or {}).get("datasetId"), sheet))
    if dup:
        return _join_err("DUPLICATE_JOIN", f"这条关联配不成：{dup}",
                         hint="同一张表在一条链上只能出现一次（要给一张表挂两次得先有区分两次的列名前缀）")

    table = sheets[0].get("tableName") or sheets[0].get("name")
    cols = None
    # 这条连接上**已经够得着的库**：主表自己那本用空前缀（不 attach），之后每挂进来一本记一笔。
    # 记这一笔是必须的——一条链上两步可能落在**同一本**别的库里（客户与区域表在同一个工作簿的
    # 两张 sheet），那时第 2 步要复用第 1 步挂的那个别名，而不是把同一个文件再 ATTACH 一遍
    # （DuckDB 不许同一个库挂两个名字）。
    quals: dict = {own_ddir: ""}
    for i, join in enumerate(joins):
        got = _apply_step(con, project_id, source, joins, i, join, table, cols, quals)
        if isinstance(got, dict):
            return got
        table, cols = got
    view = table

    # --- 合成 sheet：视图的真实画像 → 确定性语义推导（复用现成那两件，不新写一套维度/指标）。
    #     **sheet 名沿用主表那个**：`for_source` 按名字收窄，下游（组件 query.sheet / 筛选器）
    #     认的也是这个名字——换掉它等于把这份源上已有的卡片全打成 UNKNOWN_SHEET。
    prof_sheet = _profile_sheet(con, sheet, view, [])
    model_sheet = {
        "name": sheet,
        "tableName": view,
        "rowCount": prof_sheet.get("rowCount") or 0,
        **semantic.infer_sheet(prof_sheet),
    }
    return {**sub_model, "sheets": [model_sheet]}, {**sub_profile, "sheets": [prof_sheet]}


def _apply_step(con, project_id: str, source: dict, joins: list, i: int,
                join: dict, left_table: str, left_cols: list | None, quals: dict):
    """接上第 `i` 步（从 0 数）。成功 → `(视图名, 视图的列)`；失败 → `_join_err(...)` 那种 dict。

    `left_table` / `left_cols` 是**这一步的左表**（第 0 步是主表那张物理表，之后每一步都是上一步
    造出来的视图；`left_cols` 为 None = 还没 DESCRIBE 过，由这里补）。关联键要按**物理列名**核，
    而视图的列名就是 DESCRIBE 出来的那批——右表进来的列已经在里面带着 `·` 前缀了，所以第 2 步
    写 `on[].left = 客户·区域` 是对的、也是唯一能引用的写法。

    `quals` 是这条连接上「库目录 → 前缀」的账（调用方起的头，主表那本用空串）。这一步的右库
    若已经在账上（同一个工作簿的另一张 sheet、或又一步挂在同一本库上）就复用那个前缀。

    视图名取**这条链到这一步为止**那个哈希（`joins[:i+1]`）：中间那几张视图因此也有确定的名字，
    报错里念得出、日志里对得上；最后一步那个恰好就是整条链的名字。
    """
    with_ = join["with"]
    right_sheet = with_["sheet"]
    pre = _existing_dataset({"projectId": project_id, "datasetId": with_["datasetId"]})
    if isinstance(pre, dict):
        # **不隐式触发一次导入**：导入是用户在文件管理器里做的动作，在生成 cube 的路径上顺手导入，
        # 会让一次「导出」变成一次写盘。
        return _join_err("JOIN_DATASET_MISSING",
                         f"第 {i + 1} 条关联的表所在的数据集不在这个项目里（{with_['datasetId']}）",
                         hint="先把那张表导入进来，再回来配这条关联")
    _, _, right_ddir = pre

    # 同一个库里的两张表**不 attach**；不同的库才挂进来，一本只挂一次（见 `quals`）。
    # 别名按挂进来的次序取（`sp_j0` = 第一本，见 ATTACH_ALIAS）；而每个 (datasetId, sheet) 在链上
    # 只出现一次（`chain_error`），所以同一个文件不会被挂两遍。
    if right_ddir in quals:
        qual = quals[right_ddir]
    else:
        alias = f"{ATTACH_ALIAS}{len(quals) - 1}"
        _detach(con, alias)                   # 同一条连接上重复调用时的保险（见 ATTACH_ALIAS）
        con.execute(f"ATTACH {_lit(str(right_ddir / 'data.duckdb'))} AS {alias} (READ_ONLY)")
        qual = quals[right_ddir] = f"{alias}."

    right_table = _table_of(con, qual, right_sheet)
    if not right_table:
        return _join_err("UNKNOWN_SHEET", f"第 {i + 1} 条关联：关联数据集里没有 sheet「{right_sheet}」")
    try:
        if left_cols is None:
            left_cols = _columns_of(con, "", left_table)
        right_cols = _columns_of(con, qual, right_table)
    except Exception as e:  # noqa: BLE001
        return _join_err("BAD_JOIN", f"第 {i + 1} 条关联读不出这两张表：{e}",
                         hint="先确认主表与关联表都还在")

    # --- 关联键：两边都按**物理列名**核（`on.right` 不带前缀，前缀只加在视图的列名上）
    for k, pair in enumerate(join["on"]):
        if pair["left"] not in left_cols:
            return _join_err("UNKNOWN_COLUMN",
                             f"第 {i + 1} 条关联的左边没有列「{pair['left']}」（on[{k}].left）",
                             available=left_cols)
        if pair["right"] not in right_cols:
            return _join_err("UNKNOWN_COLUMN",
                             f"第 {i + 1} 条关联的表里没有列「{pair['right']}」（on[{k}].right）",
                             available=right_cols)

    # --- 前缀化之后的右表列名与左边已有的列撞了：视图里会出现两个同名列，之后每一处 SELECT * 都是
    #     歧义。构造上本该不可能（前缀来自另一张表的名字），但左边叫「客户·地区」的列是存在的
    #     ——那正是第 1 步带进来的。同一个 sheet 被挂两次的**好话**在 `chain_error` 里说，
    #     这里是兜底（不同数据集里同名的 sheet）。
    renamed = [f"{right_sheet}{JOIN_SEP}{c}" for c in right_cols]
    dup = [n for n in renamed if n in left_cols]
    if dup:
        return _join_err("BAD_JOIN", f"第 {i + 1} 条关联之后列名「{dup[0]}」重了（左边已有同名列）",
                         hint="给那一列改个名，或换一种关联")

    # --- 造视图。右表列**逐列显式列出并改名**（不能 `r.*`）：那正是协议定死的前缀规则，
    #     也是「哪些列进了视图」这件事唯一的可读处。
    view = join_view_name((source or {}).get("id") or "", joins[:i + 1])
    select = ["l.*"] + [f"r.{_q(c)} AS {_q(n)}" for c, n in zip(right_cols, renamed)]
    on_sql = " AND ".join(f"l.{_q(p['left'])} = r.{_q(p['right'])}" for p in join["on"])
    keyword = "LEFT JOIN" if join["type"] == "left" else "JOIN"
    try:
        con.execute(
            f"CREATE OR REPLACE TEMP VIEW {_q(view)} AS "
            f"SELECT {', '.join(select)} "
            f"FROM {_q(left_table)} AS l {keyword} {qual}{_q(right_table)} AS r ON {on_sql}"
        )
        rows = int(con.execute(f"SELECT count(*) FROM {_q(view)}").fetchone()[0] or 0)
    except Exception as e:  # noqa: BLE001
        return _join_err("BAD_JOIN", f"第 {i + 1} 条关联建不出来：{e}")

    if rows > MAX_JOIN_ROWS:
        left_rows = int(con.execute(f"SELECT count(*) FROM {_q(left_table)}").fetchone()[0] or 0)
        right_rows = int(con.execute(f"SELECT count(*) FROM {qual}{_q(right_table)}").fetchone()[0] or 0)
        return _join_err(
            "JOIN_TOO_LARGE",
            f"第 {i + 1} 条关联之后 {rows:,} 行，超过上限 {MAX_JOIN_ROWS:,}：左边 {left_rows:,} 行 × "
            f"关联表 {right_rows:,} 行。多半是关联键不是唯一的（一个客户对多张订单），"
            f"先确认「一」那一侧再加",
            rows=rows, leftRows=left_rows, rightRows=right_rows, limit=MAX_JOIN_ROWS)

    return view, left_cols + renamed


def _detach(con, alias: str):
    """把上一次 ATTACH 下来的那个库摘掉（同一条连接上连着调两次 `apply_join` 时才有意义）。

    **只在再挂同一个别名之前调**：视图是按连接活的、且它读的是 ATTACH 进来的那张物理表，
    所以在 `apply_join` 返回之后到连接关掉之前，这几本库都得挂着（调用点随后就在这条连接上跑
    `build_cube` / 取数）。"""
    try:
        con.execute(f"DETACH {alias}")
    except Exception:  # noqa: BLE001
        pass


def _lit(s: str) -> str:
    """SQL 字符串字面量转义（ATTACH 的路径）。单引号走 DuckDB 的双写。"""
    return "'" + str(s).replace("'", "''") + "'"
