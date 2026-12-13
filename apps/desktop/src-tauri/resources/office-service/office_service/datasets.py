"""数据集：Excel/CSV → DuckDB，以及画像（Profiler）。

AI 报表链路的最底层（`docs/Excel_AI_报表系统技术架构方案-修订版.md` §5/§6）。
语义层在 semantic.py，查询层（Query DSL / SQL Builder）在 query_dsl.py。

- dataset-import   源文件 → `<OFFICE_SHARE_DIR>/datasets/<projectId>/<datasetId>/data.duckdb`（每个 sheet 一张表）
- dataset-profile  库里的表 → profile.json（字段名/类型/空值率/唯一值/数值统计/Top 值/样例/质量问题）
- dataset-model    画像 → metadata.json（语义层：维度/度量，LLM 只说名字，不说列名）
- dataset-inspect  画像 + 语义层 → 喂给 LLM 的紧凑清单
- dataset-drop     删掉一个数据集目录

落位与生命周期：数据集是**跨会话的持久资产**，不是 run 的临时产出。`src-tauri/src/lib.rs` 的启动清扫
会删 `office-share/<runId>/` 收口孤儿产物，但显式跳过 `datasets/` —— 清了等于每次启动丢光。

职责边界：本模块跑在 sidecar **主进程**，不进 `data_exec` 沙箱（§5.3）。沙箱里是 LLM 临时写的 pandas
探索代码；这里是我们的确定性代码。两者不要混。
"""
import datetime
import hashlib
import json
import math
import os
import pathlib
import re
import shutil
import threading

import pandas as pd

try:  # duckdb 走 bundled python（setup-windows-runtime.mjs 的 DEPS）。缺了只废掉数据集命令，不让 sidecar 起不来。
    import duckdb
except Exception:  # noqa: BLE001
    duckdb = None

from office_service import semantic


# `_err`：老 `office_tools.py` 里那两行的小助手。那个模块是 **officecli-sdk 的工具层**，
# DSH 换底座时整支退役了（今天已经是死代码），而本模块要的**只有这一样** —— 所以
# 2026-10-09 恢复编辑器时照旧把它定义在这儿，不往回捡整个 `office_tools`。
def _err(category: str, msg: str, **extra) -> dict:
    return {"ok": False, "category": category, "markdown": f"**错误**：{msg}", **extra}


DATASETS_DIR = pathlib.Path(os.environ.get("OFFICE_SHARE_DIR", "/tmp")) / "datasets"
PROJECTS_FILES_DIR = os.environ.get("PROJECTS_FILES_DIR", "")

SHEETS_TABLE = "_sheets"          # 登记表：sheet 名 → 物理表名/行数/导入期备注
SOURCE_EXTS = {".xlsx", ".xlsm", ".csv", ".tsv"}
MAX_SAMPLE_ROWS = 100             # 画像里存几行样例。**给人看的那条路**（数据源预览弹窗）；也是能取的上限
PROMPT_SAMPLE_ROWS = 5            # 调用方没点名要几行时回几行 = **喂模型的那条路**（见 `_sample_rows`）
MAX_TOP_VALUES = 5
TOP_VALUES_MAX_DISTINCT = 50      # 唯一值超过此数就不列 Top 值（高基数列列了也没意义）
MAX_ROW_LIMIT = 10000             # 单次查询返回行数上限（query_dsl 也用）

# 画像缓存（profile.json）的版本号。**进缓存判定**：号一变，老缓存全部重算。
# v1 = 没有版本号的那一版（`allSheets` 戳还兼着完整性判定）；v2 = 完整性戳标准化成本字段；
# v3 = 样例 50 行 → 100 行（只存行数的改动，但老缓存里就是只有 50 行，不重算的话预览只能给到 50）。
PROFILE_VERSION = 3

_SEG = re.compile(r"^[^/\\]{1,128}$")
_LOCKS: dict[str, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()

_TYPE_MAP = {
    "BOOLEAN": "boolean",
    "TINYINT": "number", "SMALLINT": "number", "INTEGER": "number", "BIGINT": "number",
    "HUGEINT": "number", "UTINYINT": "number", "USMALLINT": "number", "UINTEGER": "number",
    "UBIGINT": "number", "FLOAT": "number", "REAL": "number", "DOUBLE": "number",
    "DECIMAL": "number", "NUMERIC": "number",
    "DATE": "date", "TIME": "date", "TIMESTAMP": "date",
    "TIMESTAMP WITH TIME ZONE": "date", "TIMESTAMP_S": "date", "TIMESTAMP_MS": "date",
    "TIMESTAMP_NS": "date",
    "VARCHAR": "string", "CHAR": "string", "TEXT": "string", "STRING": "string",
}
_NUMERIC_HINTS = ("INT", "DOUBLE", "FLOAT", "REAL", "DECIMAL", "NUMERIC")


# ---------------------------------------------------------------------------
# 路径 / 锁
# ---------------------------------------------------------------------------

def _dataset_lock(key: str) -> threading.Lock:
    """按数据集分锁：导入是唯一写者，但不同数据集之间不该互相排队。"""
    with _LOCKS_GUARD:
        return _LOCKS.setdefault(key, threading.Lock())


def _safe_seg(v) -> str | None:
    """projectId / datasetId 是路径段，须是单个合法文件名。"""
    v = (v or "").strip()
    if not v or v in (".", "..") or not _SEG.match(v):
        return None
    return v


def _within(child: pathlib.Path, parent: str) -> bool:
    """child 是否在 parent 目录内（Windows 盘符/大小写不敏感）。parent 为空 → 一律拒绝（fail-closed）。"""
    if not parent:
        return False
    try:
        c = os.path.normcase(str(child))
        p = os.path.normcase(str(pathlib.Path(parent)))
        return os.path.commonpath([c, p]) == p
    except ValueError:  # 不同盘符
        return False


def _q(name: str) -> str:
    """SQL 标识符引用（列名/sheet 名保留中文、空格、引号）。"""
    return '"' + str(name).replace('"', '""') + '"'


def _jsonable(v):
    """聚合结果 → 可 JSON 序列化（date/Decimal/NaN/inf 都是 json.dumps 的雷）。"""
    if v is None:
        return None
    if isinstance(v, float):
        return None if (math.isnan(v) or math.isinf(v)) else v
    if isinstance(v, (datetime.date, datetime.datetime, datetime.time)):
        return v.isoformat()
    if hasattr(v, "as_tuple") and hasattr(v, "is_finite"):  # decimal.Decimal
        f = float(v)
        return None if (math.isnan(f) or math.isinf(f)) else f
    if isinstance(v, (str, int, bool)):
        return v
    return str(v)


# ---------------------------------------------------------------------------
# 读源文件
# ---------------------------------------------------------------------------

def _normalize_columns(df: pd.DataFrame) -> tuple[pd.DataFrame, list[str]]:
    """列名去空白、补空列名、去重。返回 (df, 备注)。备注要落盘——重命名的事实只在导入这一刻存在。"""
    notes: list[str] = []
    seen: dict[str, int] = {}
    names: list[str] = []
    for i, c in enumerate(df.columns):
        raw = "" if c is None else str(c).strip()
        if not raw or raw.lower() == "nan" or raw.startswith("Unnamed:"):
            name = f"列{i + 1}"
            notes.append(f"第 {i + 1} 列没有列名，已按位置命名为「{name}」")
        else:
            name = raw
        if name in seen:
            seen[name] += 1
            dup = f"{name}_{seen[name]}"
            notes.append(f"列名「{name}」重复，第 {seen[name]} 个已改名为「{dup}」")
            name = dup
        else:
            seen[name] = 1
        names.append(name)
    df = df.copy()
    df.columns = names
    return df, notes


def _read_csv(p: pathlib.Path, sep: str) -> pd.DataFrame:
    """编码嗅探：国内 Excel 导出的 csv 常见 GBK；latin-1 是永不抛的兜底，必须放最后。
    dtype=object 的理由同 `_read_source`（保住前导零）。"""
    for enc in ("utf-8-sig", "gbk", "utf-16", "latin-1"):
        try:
            return pd.read_csv(p, sep=sep, encoding=enc, dtype=object)
        except UnicodeDecodeError:
            continue
    raise ValueError(f"无法解码 {p.name}")


def _read_source(p: pathlib.Path) -> dict[str, pd.DataFrame]:
    """源文件 → {sheet 名: DataFrame}。xlsx 走 pandas/openpyxl，**不用** DuckDB 的 excel 扩展
    ——那个要 `INSTALL excel` 联网下载，用户离线时直接挂。

    `dtype=object` 是必须的：pandas 3 的默认推断会把文本单元格「007」直接转成整数 7，
    工号/邮编/商品编码的前导零当场丢失，而且**毫无痕迹**。走 object 则保持文件里真实的
    单元格值（文本还是文本，数字还是数字），类型交给 DuckDB 按实际值判。
    """
    ext = p.suffix.lower()
    if ext in (".csv", ".tsv"):
        return {p.stem: _read_csv(p, "\t" if ext == ".tsv" else ",")}
    frames = pd.read_excel(p, sheet_name=None, dtype=object)
    return {str(k): v for k, v in frames.items()}


def _source_rel(src: pathlib.Path) -> pathlib.Path | None:
    """源文件 → 相对 PROJECTS_FILES_DIR 的路径；不在其内则 None。"""
    try:
        return pathlib.Path(os.path.normcase(str(src))).relative_to(
            pathlib.Path(os.path.normcase(PROJECTS_FILES_DIR)))
    except (ValueError, OSError):
        return None


def _dataset_id_for(src: pathlib.Path) -> str | None:
    """datasetId = 源文件相对路径的哈希（前 16 位）。换数据盘时源与数据集一起搬，id 不变；
    同项目不同分组下的同名文件也不会撞。**这里是唯一的算法出处**——导入与按源删除都走它。"""
    rel = _source_rel(src)
    return hashlib.sha1(rel.as_posix().encode("utf-8")).hexdigest()[:16] if rel is not None else None


def _table_name(sheet: str, taken: set[str]) -> str:
    base = f"{sheet}_" if sheet == SHEETS_TABLE else sheet
    t, n = base, 1
    while t in taken:
        n += 1
        t = f"{base}_{n}"
    taken.add(t)
    return t


def _is_timestamp_family(dtype: str) -> bool:
    """DuckDB 那一族时间戳：`TIMESTAMP` / `TIMESTAMP WITH TIME ZONE` / `TIMESTAMP_S|MS|NS`。
    **不含 `TIME`**：只有时分秒的列转 DATE 会落到 1970-01-01，那不是降级是编数据。"""
    return "TIMESTAMP" in (dtype or "").upper()


def _downcast_midnight_timestamps(con, table: str) -> list[str]:
    """把**整列都是零点**的时间戳列降级成 DATE，返回降级了的列名（2026-09-26）。

    为什么要有这一条：Excel 里的日期格经 openpyxl 交出来是 `datetime`，`CREATE TABLE AS SELECT`
    按值推断成 TIMESTAMP，`_jsonable` 于是吐出 `2024-03-15T00:00:00`——用户看到的就是
    「原数据中只有日期，表格里的日期后面却有时间」。时分秒全为零时它不携带任何信息，而 DATE 才是
    这一列真正的语义（`_TYPE_MAP` 与 cube 的粒度判定两边本来就都归到 `date`）。
    显示那一侧另有一条同源规则兜住**存量数据集**与 `date_trunc('month', …)` 这类派生轴
    （DuckDB 对 DATE 入参照样返回 TIMESTAMP，见 `report-format.plainText`）。

    **判据是「全列」不是「这一格」**：一列里混着真有时分秒的（打卡时间那种）就一格都不动——
    降级是有损的，只有整列都零点时它才无损。NULL 既不算零点也不算非零点（比较结果是 UNKNOWN），
    所以全空的时间戳列也会降级成 DATE：空列没有「几分几秒」可言。

    **类型问 DuckDB、不问 pandas**：`dtype=object` 读进来的那种列里装的是 `datetime` 对象，
    推断出的类型与 pandas 的 dtype 不一定同形，只有库里那份 `information_schema` 说了算。"""
    rows = con.execute(
        "SELECT column_name, data_type FROM information_schema.columns "
        "WHERE table_name = ? ORDER BY ordinal_position", [table]).fetchall()
    out: list[str] = []
    for name, dtype in rows:
        if not _is_timestamp_family(dtype):
            continue
        off = con.execute(
            f"SELECT COUNT(*) FROM {_q(table)} "
            f"WHERE date_trunc('day', {_q(name)}) <> {_q(name)}").fetchone()[0]
        if off:
            continue
        con.execute(f"ALTER TABLE {_q(table)} ALTER COLUMN {_q(name)} TYPE DATE")
        out.append(name)
    return out


# ---------------------------------------------------------------------------
# 上一代数据集的保留 / 还原 / 丢弃
#
# 重导是就地销毁：同一源文件路径推出同一个 datasetId，库与衍生文件被删了重建。
# 「报表刷新」要在用户确认前就把新文件导进来（不然算不出字段映射与对账），于是用户
# 一旦取消，盘上只剩「报表还是旧的、数据集已经是新的」——这正是 §18 要防的静默错配。
# 所以重导前把上一代挪进 prev/，取消时挪回来。
# ---------------------------------------------------------------------------

PREV_DIR = "prev"


def _derived_paths(ddir: pathlib.Path) -> tuple[pathlib.Path, ...]:
    """导入产出的一切：库、WAL、画像、语义层。换数据后它们全都过期。"""
    db = ddir / "data.duckdb"
    return (db, pathlib.Path(str(db) + ".wal"), ddir / "profile.json", semantic.path_of(ddir))


def _stash_prev(ddir: pathlib.Path) -> bool:
    """把上一代挪进 prev/（先清掉更早那份）。返回是否真的留下了东西。

    **旧库挪不动时抛 OSError**（多半是别的进程还开着它），由调用方中止整次导入。不能容忍这种
    情况继续往下走：后面任何一步失败，清理逻辑都会按 _derived_paths 把文件删掉，而挪不走的
    旧库还躺在原位——那等于把用户原来的数据删了。"""
    prev = ddir / PREV_DIR
    shutil.rmtree(prev, ignore_errors=True)
    prev.mkdir(parents=True, exist_ok=True)
    moved = False
    db = ddir / "data.duckdb"
    if db.exists():
        try:
            db.replace(prev / db.name)
        except OSError:
            shutil.rmtree(prev, ignore_errors=True)
            raise
        moved = True
    for src in _derived_paths(ddir):  # 库已经在上面单独处理过了，这里跳过
        if src.exists():
            try:
                src.replace(prev / src.name)
                moved = True
            except OSError:  # 单个衍生文件挪不动不该让整次导入失败（画像/语义层丢了会重算）
                pass
    if not moved:
        shutil.rmtree(prev, ignore_errors=True)
    return moved


def _restore_prev(ddir: pathlib.Path) -> bool:
    """prev/ 挪回原位，覆盖当前这一代。prev/ 不存在则什么都不做。"""
    prev = ddir / PREV_DIR
    if not prev.is_dir():
        return False
    for stale in _derived_paths(ddir):
        if stale.exists():
            stale.unlink()
    for src in prev.iterdir():
        src.replace(ddir / src.name)
    shutil.rmtree(prev, ignore_errors=True)
    return True


def _discard_prev(ddir: pathlib.Path) -> None:
    shutil.rmtree(ddir / PREV_DIR, ignore_errors=True)


# ---------------------------------------------------------------------------
# dataset-import
# ---------------------------------------------------------------------------

def dataset_import(req: dict) -> dict:
    """源文件 → DuckDB。同一源文件重导是原地刷新（datasetId 由源文件相对路径推出，稳定）。"""
    if duckdb is None:
        return _err("DUCKDB_MISSING", "bundled python 里没有 duckdb，需重建运行时（见 setup-windows-runtime.mjs）")

    project_id = _safe_seg(req.get("projectId"))
    if not project_id:
        return _err("ARG_INVALID", "缺少或非法 projectId")

    src_raw = (req.get("sourcePath") or "").strip()
    if not src_raw:
        return _err("ARG_INVALID", "缺少 sourcePath")
    try:
        src = pathlib.Path(src_raw).resolve(strict=True)
    except OSError:
        return _err("FILE_MISSING", f"源文件不存在: {src_raw}")
    if not src.is_file():
        return _err("FILE_MISSING", f"不是文件: {src_raw}")
    if not _within(src, PROJECTS_FILES_DIR):
        return _err("PATH_DENIED", f"源文件不在项目目录内: {src}")
    if src.suffix.lower() not in SOURCE_EXTS:
        return _err("ARG_INVALID", f"不支持的类型 {src.suffix}（仅 {', '.join(sorted(SOURCE_EXTS))}）")

    # 相对 PROJECTS_FILES_DIR 的路径做哈希：换数据盘时源与数据集一起搬，id 不变；同项目不同分组同名文件也不撞。
    dataset_id = _dataset_id_for(src)
    if not dataset_id:
        return _err("PATH_DENIED", f"源文件不在项目目录内: {src}")
    ddir = DATASETS_DIR / project_id / dataset_id

    try:
        frames = _read_source(src)
    except Exception as e:  # noqa: BLE001
        return _err("IMPORT_FAILED", f"读取失败: {e}")

    with _dataset_lock(f"{project_id}/{dataset_id}"):
        ddir.mkdir(parents=True, exist_ok=True)
        db = ddir / "data.duckdb"
        # 重导：先挪走旧库与**衍生文件**。库不能就地覆盖——sheet 少了/列变了都会留下旧表；
        # 画像与语义层同理：数据换了它们就过期了，留着会让后面每一个环节静默地拿旧数字算新问题。
        # 挪进 prev/ 而不是删，是为了让「刷新」被取消时能真的还原（见 dataset_prev）。
        try:
            _stash_prev(ddir)
        except OSError as e:
            return _err("DATASET_BUSY", f"上一代数据集正被占用，无法重导（{e}）。请关掉打开它的程序后重试。")
        con = duckdb.connect(str(db))
        try:
            con.execute(f"CREATE TABLE {_q(SHEETS_TABLE)} "
                        "(name VARCHAR, table_name VARCHAR, ordinal INTEGER, row_count BIGINT, notes VARCHAR)")
            taken: set[str] = {SHEETS_TABLE}
            sheets: list[dict] = []
            warnings: list[str] = []
            for ordinal, (sheet, df) in enumerate(frames.items()):
                if len(df.columns) == 0:
                    warnings.append(f"「{sheet}」没有任何列，已跳过")
                    continue
                df, notes = _normalize_columns(df)
                table = _table_name(sheet, taken)
                con.register("_incoming", df)
                try:
                    con.execute(f"CREATE TABLE {_q(table)} AS SELECT * FROM _incoming")
                finally:
                    con.unregister("_incoming")
                # 「库里只有日期」的那一列不该长着时分秒（见 `_downcast_midnight_timestamps`）。
                # 降级的列**不进 warnings**：这是把类型摆正，不是用户要修的东西。
                _downcast_midnight_timestamps(con, table)
                con.execute(f"INSERT INTO {_q(SHEETS_TABLE)} VALUES (?, ?, ?, ?, ?)",
                            [sheet, table, ordinal, len(df), json.dumps(notes, ensure_ascii=False)])
                sheets.append({"name": sheet, "tableName": table, "rows": len(df), "columns": len(df.columns)})
                warnings.extend(f"「{sheet}」{n}" for n in notes)
            if not sheets:
                raise ValueError(f"「{src.name}」里没有可导入的表（共 {len(frames)} 个 sheet）")
        except Exception as e:  # noqa: BLE001
            con.close()
            # 半成品不留在盘上冒充可用数据集。但上一代还在 prev/ 里——导入失败不该让用户连
            # 旧数据集都失去，所以清掉半成品后把它换回来；本来就没有上一代才整个删掉。
            for stale in _derived_paths(ddir):
                if stale.exists():
                    stale.unlink()
            if not _restore_prev(ddir):
                shutil.rmtree(ddir, ignore_errors=True)
            return _err("IMPORT_FAILED", f"导入失败: {e}")
        con.close()

    return {"ok": True, "datasetId": dataset_id, "datasetDir": str(ddir),
            "source": src.name, "sheets": sheets, "warnings": warnings}


# ---------------------------------------------------------------------------
# dataset-profile
# ---------------------------------------------------------------------------

def _is_numeric(ctype: str) -> bool:
    up = ctype.upper()
    return any(h in up for h in _NUMERIC_HINTS)


def _top_values(con, table: str, column: str, limit: int = MAX_TOP_VALUES) -> list[dict]:
    q = _q(column)
    rows = con.execute(
        f"SELECT {q} AS v, count(*) AS n FROM {_q(table)} WHERE {q} IS NOT NULL "
        f"GROUP BY {q} ORDER BY n DESC, v ASC LIMIT {int(limit)}"
    ).fetchall()
    return [{"value": _jsonable(v), "count": int(n)} for v, n in rows]


def _column_stats(con, table: str, described: list[tuple]) -> tuple[int, list[dict]]:
    """一次全表扫描出所有列的统计。聚合表达式按位置索引取值——不用列名拼别名，
    否则用户列名（如「nn_金额」）会和我们的别名相撞。"""
    exprs = ["count(*)"]
    layout: dict[str, dict[str, int]] = {}
    idx = 1
    for cname, ctype, *_ in described:
        q = _q(cname)
        per: dict[str, int] = {}
        for kind, expr in (("nn", f"count({q})"), ("nd", f"count(DISTINCT {q})"),
                           ("min", f"min({q})"), ("max", f"max({q})")):
            per[kind] = idx
            exprs.append(expr)
            idx += 1
        if _is_numeric(ctype):
            per["sum"] = idx
            exprs.append(f"sum({q})")
            idx += 1
            per["avg"] = idx
            exprs.append(f"avg({q})")
            idx += 1
        layout[cname] = per
    row = con.execute(f"SELECT {', '.join(exprs)} FROM {_q(table)}").fetchone()
    total = int(row[0] or 0)

    columns: list[dict] = []
    for cname, ctype, *_ in described:
        per = layout[cname]
        non_null = int(row[per["nn"]] or 0)
        col = {
            "name": cname,
            "type": _TYPE_MAP.get(ctype.upper().split("(")[0].strip(), None) or "string",
            "rawType": ctype,
            "nullRate": round(1 - (non_null / total), 6) if total else 0,
            "distinctCount": int(row[per["nd"]] or 0),
            "min": _jsonable(row[per["min"]]),
            "max": _jsonable(row[per["max"]]),
        }
        if "sum" in per:
            col["sum"] = _jsonable(row[per["sum"]])
            col["avg"] = _jsonable(row[per["avg"]])
        if ctype.upper().split("(")[0].strip() not in _TYPE_MAP:
            col["unsupportedRawType"] = True
        columns.append(col)
    return total, columns


def _quality_issues(table: str, described: list[tuple], columns: list[dict], con) -> list[str]:
    """结构性质量问题。字段映射猜错是最贵的 bug（§18），画像要把可疑处先说出来。"""
    issues: list[str] = []
    for (cname, ctype, *_), col in zip(described, columns):
        if col["nullRate"] >= 1:
            issues.append(f"「{cname}」整列为空")
        elif col["distinctCount"] == 1:
            issues.append(f"「{cname}」只有一个取值，聚合时没有区分度")
        if col.get("unsupportedRawType"):
            issues.append(f"「{cname}」的类型 {ctype} 不在产品词表内，已按字符串处理")
        # 数字列被存成了文本：图表会退化成计数、求和会直接报错，是常见且真实的坑。
        # 但「带前导零的文本」是编码字段（工号 007、邮编 010000），转数字等于毁数据——
        # 这两种必须分开说，否则这条提示本身就会把 LLM 推向错误操作。
        # 只在基数有界时查（高基数的文本列是姓名/地址，不是数字格式错）。
        if col["type"] == "string" and 1 < col["distinctCount"] <= 200:
            castable, leading_zero, non_null = con.execute(
                f"SELECT count(*) FILTER (WHERE TRY_CAST({_q(cname)} AS DOUBLE) IS NOT NULL), "
                f"count(*) FILTER (WHERE regexp_matches(TRIM({_q(cname)}), '^-?0[0-9]')), count(*) "
                f"FROM {_q(table)} WHERE {_q(cname)} IS NOT NULL"
            ).fetchone()
            if non_null and castable == non_null:
                if leading_zero:
                    issues.append(f"「{cname}」是编码类字段（值带前导零，如 007），已按文本原样保留，"
                                  f"不要转成数字")
                else:
                    issues.append(f"「{cname}」整列都是数字，但被存成了文本（求和/画图前需要转类型）")
            elif non_null and castable / non_null >= 0.8:
                issues.append(f"「{cname}」大部分是数字，但混有 {non_null - castable} 个非数字值，整列已按文本处理")
    return issues


def _profile_sheet(con, sheet: str, table: str, notes: list[str]) -> dict:
    described = con.execute(f"DESCRIBE {_q(table)}").fetchall()
    total, columns = _column_stats(con, table, described)
    for col in columns:
        # Top 值说明「这一列的取值分布」；每行都不重复的列（单号/姓名）没有分布可言，列出来是噪音。
        if 1 < col["distinctCount"] <= TOP_VALUES_MAX_DISTINCT and col["distinctCount"] < total:
            col["topValues"] = _top_values(con, table, col["name"])
    names = [d[0] for d in described]
    sample = [
        {n: _jsonable(v) for n, v in zip(names, r)}
        for r in con.execute(f"SELECT * FROM {_q(table)} LIMIT {MAX_SAMPLE_ROWS}").fetchall()
    ]
    return {
        "name": sheet,
        "rowCount": total,
        "columns": columns,
        "sampleRows": sample,
        "qualityIssues": notes + _quality_issues(table, described, columns, con),
    }


def _sample_rows(sheet: dict, want=None) -> list[dict]:
    """样例行的**这一次这一份**：默认给模型的几行，调用方点名就按它要的给（上限是画像里存的那份）。

    同一条 `dataset-inspect` 回来的 `sampleRows` 有两个读者，要的行数差二十倍：

    - **喂模型**（`agent-runner` 的 `inspectDatasetTool` → `inspectSheetMd`）：样例整段进提示词，
      token 按行算，而模型要判断的无非是「这一列长什么样、有没有脏值」——`PROMPT_SAMPLE_ROWS` 够。
    - **给人看**（数据源预览弹窗）：作者要拿它认列、对数，5 行看不到什么。

    所以行数由**调用方**说（`req["sampleRows"]`），不说就按喂模型那档。**上限钉在画像里存的那份**
    ——要更多就得改 `MAX_SAMPLE_ROWS` 并让画像重建，不另开一条取数路径（§17 那条教训：屏幕上看到
    的必须与画像里存的是同一份）。取不出来（非整数、负数）一律回默认档，不抛。
    """
    rows = sheet.get("sampleRows") or []
    if want is None:
        return rows[:PROMPT_SAMPLE_ROWS]
    try:
        n = int(want)
    except (TypeError, ValueError):
        return rows[:PROMPT_SAMPLE_ROWS]
    return rows[:max(0, min(n, MAX_SAMPLE_ROWS))]


def dataset_profile(req: dict) -> dict:
    """库里的表 → profile.json。一次生成多次复用（同一数据集的报表规划都读它）。

    `sheet` 只筛**这一次的返回**，不筛落盘那份：profile.json 是全数据集的缓存，`ensure_profile`
    按 mtime 复用它、`ensure_model` 拿它推语义层。写窄了，语义层就只剩一个 sheet，保存引用同一
    数据集其它 sheet 的报表会被判 UNKNOWN_SHEET / NO_DATASOURCE——报表本身一个字都没错，
    作者却只看到「无法保存」（2026-09-26 用户报的那一例：数据源预览弹窗按 `source.sheet` 调了这里）。"""
    if duckdb is None:
        return _err("DUCKDB_MISSING", "bundled python 里没有 duckdb，需重建运行时（见 setup-windows-runtime.mjs）")

    project_id = _safe_seg(req.get("projectId"))
    dataset_id = _safe_seg(req.get("datasetId"))
    if not project_id or not dataset_id:
        return _err("ARG_INVALID", "缺少或非法 projectId/datasetId")

    ddir = DATASETS_DIR / project_id / dataset_id
    db = ddir / "data.duckdb"
    if not db.exists():
        return _err("DATASET_MISSING", f"数据集不存在: {dataset_id}")
    only = (req.get("sheet") or "").strip()

    with _dataset_lock(f"{project_id}/{dataset_id}"):
        con = duckdb.connect(str(db), read_only=True)
        try:
            rows = con.execute(
                f"SELECT name, table_name, notes FROM {_q(SHEETS_TABLE)} ORDER BY ordinal"
            ).fetchall()
            if only and all(r[0] != only for r in rows):
                return _err("SHEET_MISSING", f"数据集里没有 sheet「{only}」")
            sheets = [_profile_sheet(con, name, table, json.loads(notes or "[]"))
                      for name, table, notes in rows]
        finally:
            con.close()

    profile = {
        "datasetId": dataset_id,
        "projectId": project_id,
        "importedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        # 版本戳，兼**完整性**声明：这一刻写下去的这份是**全数据集**的（`sheet` 只筛返回）。
        # `ensure_profile` 只认号对得上的缓存，所以它一变、老缓存全部重算一次。v1 是「只有
        # `allSheets: True` 没有号」那一版（按 sheet 写窄的那批缓存正是 v1 之前的）。
        "profileVersion": PROFILE_VERSION,
        "sheets": sheets,
    }
    out = ddir / "profile.json"
    out.write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
    if only:
        picked = [s for s in sheets if s["name"] == only]
        return {"ok": True, "profilePath": str(out), "profile": {**profile, "sheets": picked}}
    return {"ok": True, "profilePath": str(out), "profile": profile}


# ---------------------------------------------------------------------------
# dataset-drop
# ---------------------------------------------------------------------------

def dataset_drop(req: dict) -> dict:
    """删数据集。可给 datasetId，也可给 sourcePath（删源文件的钩子走这条——客户端不必复刻哈希算法）。"""
    project_id = _safe_seg(req.get("projectId"))
    if not project_id:
        return _err("ARG_INVALID", "缺少或非法 projectId")

    dataset_id = _safe_seg(req.get("datasetId"))
    if not dataset_id:
        src_raw = (req.get("sourcePath") or "").strip()
        if not src_raw:
            return _err("ARG_INVALID", "缺少 datasetId 或 sourcePath")
        # 源文件此刻可能已被删掉，所以不要求存在：只做路径规范化后算哈希，算不出（在项目目录外）就无需删。
        dataset_id = _dataset_id_for(pathlib.Path(src_raw))
        if not dataset_id:
            return {"ok": True, "removed": False}

    ddir = DATASETS_DIR / project_id / dataset_id
    with _dataset_lock(f"{project_id}/{dataset_id}"):
        if not ddir.exists():
            return {"ok": True, "removed": False}
        shutil.rmtree(ddir, ignore_errors=True)
    return {"ok": True, "removed": True}


# ---------------------------------------------------------------------------
# dataset-prev
# ---------------------------------------------------------------------------

def dataset_prev(req: dict) -> dict:
    """处置重导留下的上一代：restore = 还原（刷新被取消），discard = 丢弃（刷新已成功落盘）。

    没有 prev/ 就返回 no-op——首次导入本来就没有上一代可还原（换了个新路径的文件属于这种）。
    """
    project_id = _safe_seg(req.get("projectId"))
    if not project_id:
        return _err("ARG_INVALID", "缺少或非法 projectId")
    dataset_id = _safe_seg(req.get("datasetId"))
    if not dataset_id:
        return _err("ARG_INVALID", "缺少 datasetId")

    action = (req.get("action") or "").strip()
    if action not in ("restore", "discard"):
        return _err("ARG_INVALID", f"action 只能是 restore/discard，收到「{action}」")

    ddir = DATASETS_DIR / project_id / dataset_id
    with _dataset_lock(f"{project_id}/{dataset_id}"):
        if not (ddir / PREV_DIR).is_dir():
            return {"ok": True, "restored": False, "discarded": False}
        if action == "restore":
            return {"ok": True, "restored": _restore_prev(ddir), "discarded": False}
        _discard_prev(ddir)
        return {"ok": True, "restored": False, "discarded": True}


# ---------------------------------------------------------------------------
# 保证画像/语义层是最新的
# ---------------------------------------------------------------------------

def _sheet_tables(ddir: pathlib.Path) -> dict[str, str]:
    """sheet 名 → 物理表名。表名可能带 _2 后缀（sheet 重名去重），所以不能拿 sheet 名当表名。"""
    try:
        con = duckdb.connect(str(ddir / "data.duckdb"), read_only=True)
        try:
            rows = con.execute(f"SELECT name, table_name FROM {_q(SHEETS_TABLE)}").fetchall()
        finally:
            con.close()
    except Exception:  # noqa: BLE001
        return {}
    return {n: t for n, t in rows}


def _build_model(project_id: str, dataset_id: str, ddir: pathlib.Path, profile: dict) -> dict:
    with _dataset_lock(f"{project_id}/{dataset_id}"):
        model = semantic.build(profile, _sheet_tables(ddir))
        semantic.save(ddir, model)
    return model


def ensure_profile(project_id: str, dataset_id: str, ddir: pathlib.Path) -> dict | None:
    """画像比库旧（或缺失/读坏/**版本号对不上**）就重算。**不要在有锁时调用**——dataset_profile 内部自己取锁，不是可重入锁。"""
    db, pf = ddir / "data.duckdb", ddir / "profile.json"
    if pf.exists() and db.exists() and pf.stat().st_mtime >= db.stat().st_mtime:
        try:
            cached = json.loads(pf.read_text(encoding="utf-8"))
            # 版本戳（`profileVersion`）判两件事，一件都不能少：
            # ① **格式**——样例行数、将来多出来的字段，号一变老缓存就得重算，而 mtime 判定看不出来；
            # ② **完整性**——2026-09-26 之前 `dataset-profile` 按 `sheet` 写落盘文件（全仓唯一那个
            #    入口是数据源预览弹窗），缓存里可能只有一个 sheet，mtime 同样看不出来；语义层拿它
            #    推出来就缺 sheet，保存引用同数据集其它 sheet 的报表被判 UNKNOWN_SHEET（用户报的
            #    「无法保存」）。带号写下去的必然是整份画像，所以号对得上 = 一定是全的。
            if cached.get("profileVersion") == PROFILE_VERSION:
                return cached
        except Exception:  # noqa: BLE001
            pass  # 文件坏了就当没有，重建比报错有用
    r = dataset_profile({"projectId": project_id, "datasetId": dataset_id})
    return r.get("profile") if r.get("ok") else None


def ensure_model(project_id: str, dataset_id: str, ddir: pathlib.Path) -> tuple[dict | None, dict | None]:
    """→ (profile, model)，两者都保证是与当前库一致的最新版。**不要在有锁时调用。**"""
    profile = ensure_profile(project_id, dataset_id, ddir)
    if profile is None:
        return None, None
    mf, pf = semantic.path_of(ddir), ddir / "profile.json"
    if mf.exists() and pf.exists() and mf.stat().st_mtime >= pf.stat().st_mtime:
        model = semantic.load(ddir)
        # **版本号也要对得上**（2026-10-17）：推导规则变了（维度/指标改取表头）之后，
        # 老 metadata.json 还留着造出来的名字。只看 mtime 会让它一直用下去，而界面与 AI
        # 看到的清单就成了「旧规则」的残留。画像复用，重建只重算这一层，很便宜。
        if model and model.get("modelVersion") == semantic.MODEL_VERSION:
            return profile, model
    return profile, _build_model(project_id, dataset_id, ddir, profile)


def ensure_dataset(project_id: str, source_path: str) -> tuple[str, pathlib.Path] | dict:
    """源文件 → (datasetId, 数据集目录)。文件比库新（或还没导过）才重导，否则直接复用。

    比对 mtime 而不是无条件重导：重导会连带清掉画像与语义层，于是每调一次工具就重建一次，
    对一个几万行的表是实打实的浪费。文件真变了 mtime 一定会更新，所以不会漏。
    """
    try:
        src = pathlib.Path(source_path).resolve(strict=True)
    except OSError:
        return _err("FILE_MISSING", f"源文件不存在: {source_path}")
    if not src.is_file():
        return _err("FILE_MISSING", f"不是文件: {source_path}")
    if not _within(src, PROJECTS_FILES_DIR):
        return _err("PATH_DENIED", f"源文件不在项目目录内: {src}")

    dataset_id = _dataset_id_for(src)
    if not dataset_id:
        return _err("PATH_DENIED", f"源文件不在项目目录内: {src}")
    ddir = DATASETS_DIR / project_id / dataset_id
    db = ddir / "data.duckdb"
    if db.exists() and db.stat().st_mtime >= src.stat().st_mtime:
        return dataset_id, ddir

    r = dataset_import({"projectId": project_id, "sourcePath": str(src)})
    if not r.get("ok"):
        return r
    return r["datasetId"], pathlib.Path(r["datasetDir"])


def _existing_dataset(req: dict) -> tuple[str, str, pathlib.Path] | dict:
    """三个新命令共用的前置。给 datasetId 就直接用；只给 sourcePath 就按需导入
    （工具层只拿得到文件，拿不到内部 id）。返回 (projectId, datasetId, ddir) 或错误体。"""
    project_id = _safe_seg(req.get("projectId"))
    if not project_id:
        return _err("ARG_INVALID", "缺少或非法 projectId")

    dataset_id = _safe_seg(req.get("datasetId"))
    if dataset_id:
        ddir = DATASETS_DIR / project_id / dataset_id
        if not (ddir / "data.duckdb").exists():
            return _err("DATASET_MISSING", f"数据集不存在: {dataset_id}")
        return project_id, dataset_id, ddir

    src = (req.get("sourcePath") or "").strip()
    if not src:
        return _err("ARG_INVALID", "缺少 datasetId 或 sourcePath")
    got = ensure_dataset(project_id, src)
    if isinstance(got, dict):
        return got
    dataset_id, ddir = got
    return project_id, dataset_id, ddir


# ---------------------------------------------------------------------------
# dataset-model
# ---------------------------------------------------------------------------

def dataset_model(req: dict) -> dict:
    """画像 → 语义层（metadata.json）。确定性、可重复：同一份画像永远推出同一个模型。

    通常在查询前隐式触发（ensure_model），这条命令用于「我要看/我要重建」的显式场合。
    """
    pre = _existing_dataset(req)
    if isinstance(pre, dict):
        return pre
    project_id, dataset_id, ddir = pre

    profile = ensure_profile(project_id, dataset_id, ddir)
    if profile is None:
        return _err("PROFILE_MISSING", "画像生成失败")
    model = _build_model(project_id, dataset_id, ddir, profile)
    return {"ok": True, "datasetId": dataset_id, "modelPath": str(semantic.path_of(ddir)), "model": model}


# ---------------------------------------------------------------------------
# dataset-inspect
# ---------------------------------------------------------------------------

def _dimension_kinds(model_sheet: dict, prof_sheet: dict) -> dict:
    """维度名 → `{type, transform, column}`，给设计器判断「这个字段能不能配日期控件」。

    **`type` 取的是物理列的类型，不是模型里那个**：`_date_axes` 给日期轴一律写 `"date"`，
    文本存的日期（那种列 `TRY_CAST` 出来也是四条轴）照写不误；而 `filter_term` 判
    `_RANGE_OPS` 用的是**物理列**的类型（`_dim_entry` 也是这么取的，两处必须同一个口径）。
    照模型抄一遍的话，设计器会给出一个「配得上、保存时被拒」的日期范围控件。
    `transform` 只有日期轴有，用来定选择器粒度（月轴给月选择器）。

    `column` 是这个维度名背后真实的列。有了它，「这个名字是造出来的吗」是 `name != column`
    这么一句**精确判断**，不用按 `月|年|季|日` 后缀反推（真实列名叫「订单月」的并不少见）。
    客户端据此把存量的造名选项标出来，而不是拿它当字段清单。"""
    phys = {c.get("name"): (c.get("type") or "string") for c in prof_sheet.get("columns") or []}
    return {d.get("name"): {"type": phys.get(d.get("column")) or "string",
                            "transform": d.get("transform"),
                            "column": d.get("column")}
            for d in model_sheet.get("dimensions") or []}


def _with_datelike(prof_sheet: dict) -> list:
    """详情形那几列：**画像原样 + 一笔 `dateLike`**。

    概览那份一直带着它（见 `dataset_inspect` 里那段注释），详情形从前来没有——那时读它的是
    LLM，它照着 `type` 自己判断就够了。**关联源打破了这条**：一份带 `join` 的源，字段清单只有
    详情形这一条路（`_inspect_joined`），少这一笔，关联源上的日期列在界面上就配不出日期控件
    ——而 `query_dsl` 那边照样认（同一个 `semantic.is_date_like`），于是「配不出来」与
    「配得出来也存得下去」分家。判据与概览那份**同一个函数**，不新写。
    """
    return [{**c, "dateLike": semantic.is_date_like(c)} for c in prof_sheet.get("columns") or []]


def _inspect_joined(project_id: str, dataset_id: str, ddir: pathlib.Path, sheet: str,
                    join, model: dict, profile: dict, want_rows=None) -> dict:
    """关联之后的那一份清单：**现造一次临时视图**（不物化、不落盘），把视图的画像回出去。

    `join` 是一条关联、或**一条链**（2026-09-26 起，数组按顺序接；归一在 `report_join.joins_of`，
    这里原样往下传）。视图造到最后一步为止，回的是那一步之后的清单。

    这是 A1.3 里「尤其不能漏」的那一处——设计器里所有字段下拉念的就是这份清单。漏了它，
    `report_join.apply_join` 写得再对，作者也够不着右表的列，而症状只是「下拉里少了几项」，
    没人会想到是关联没生效。

    `leftRowCount` 一起回：面板要显示「主表 N 行 → 关联后 M 行」（多对多放大必须在**配的时候**
    就看得见，`10,240 → 328,401` 这行字比任何报错都管用）。两个数都是现算的，谁都不缓存。

    `sampleRows` 是**临时视图自己**的样例行（`_profile_sheet` 对视图取 `SELECT *`）——主表的列原样、
    右表的列带 `<右表名>·` 前缀，所以**预览弹窗直接把它当数据表印**：一行里哪几列来自关联表，
    看列名就知道，不用另配一份「字段来源」。`want_rows` 见 `_sample_rows`。
    """
    # 局部导入：`report_join` 依赖本模块那几件低层件（`_q` / `_existing_dataset` / `_profile_sheet`），
    # 顶层导入会成环；`query_dsl` 同理（它 import 本模块）。
    from office_service import report_join
    from office_service.query_dsl import for_source

    if duckdb is None:
        return _err("DUCKDB_MISSING", "bundled python 里没有 duckdb，需重建运行时（见 setup-windows-runtime.mjs）")
    sub_model, sub_profile = for_source(model, profile, sheet)
    if sub_model is None:
        return _err("SHEET_MISSING", f"数据集里没有 sheet「{sheet}」")
    source = {"id": "inspect", "datasetId": dataset_id, "sheet": sheet, "join": join}
    with _dataset_lock(f"{project_id}/{dataset_id}"):
        con = duckdb.connect(str(ddir / "data.duckdb"), read_only=True)
        try:
            got = report_join.apply_join(con, project_id, ddir, source, sub_model, sub_profile)
        except Exception as e:  # noqa: BLE001
            return _err("JOIN_FAILED", f"这条关联建不出来：{e}")
        finally:
            con.close()
    if isinstance(got, dict):
        return got
    joined_model, joined_profile = got
    prof_sheet = (joined_profile.get("sheets") or [{}])[0]
    model_sheet = (joined_model.get("sheets") or [{}])[0]
    return {
        "ok": True, "datasetId": dataset_id, "sheet": sheet,
        "rowCount": prof_sheet.get("rowCount"),
        "leftRowCount": (sub_profile.get("sheets") or [{}])[0].get("rowCount"),
        "columns": _with_datelike(prof_sheet),
        # 与概览同一口径：**只交表头那一批**（轴名留在模型里给存量定义与下钻用）。
        "dimensions": semantic.authored_dimensions(model_sheet),
        # 但**轴名仍要交给设计器**（关联源没有概览那份 `sheets[]`，日期链与存量轴名的
        # 选择器粒度只此一处拿得到）：与概览的 `dimensionKinds` 同一个函数、同一份口径。
        "dimensionKinds": _dimension_kinds(model_sheet, prof_sheet),
        "measures": semantic.authored_measures(model_sheet),
        "sampleRows": _sample_rows(prof_sheet, want_rows),
        "qualityIssues": prof_sheet.get("qualityIssues") or [],
    }


def dataset_inspect(req: dict) -> dict:
    """喂给 LLM 的数据集清单。不给 sheet → 所有 sheet 的紧凑概览；给了 → 该 sheet 的全量画像。

    紧凑概览是刻意的：列名、类型、语义名。统计数字（min/max/avg/Top 值/样例行）只在点名某个
    sheet 时才吐，否则一次 LLM 往返要吞掉整份画像。

    带 `join` 时走 `_inspect_joined`：**这份源带关联**（一条，或一条链——数组按顺序接），回的是
    关联之后的清单（含右表那些 `<右表名>·<列名>` 的列）。设计器里所有字段下拉念的就是这份清单，
    所以这一处不能漏——漏了它，右表的列在界面上根本不存在，作者配不出用右表列的卡片。

    `sampleRows` 是**可选的请求字段**：这次要几行样例，由调用方说（数据源预览弹窗要 100 行来印成
    一张数据表），不说就按喂模型那档——同一条返回有两个读者，要的行数差二十倍，所以不设成一个
    全局常量（见 `_sample_rows`）。
    """
    pre = _existing_dataset(req)
    if isinstance(pre, dict):
        return pre
    project_id, dataset_id, ddir = pre

    profile, model = ensure_model(project_id, dataset_id, ddir)
    if profile is None or model is None:
        return _err("PROFILE_MISSING", "画像或语义层生成失败")

    only = (req.get("sheet") or "").strip()
    if req.get("join") is not None:
        if not only:
            return _err("ARG_INVALID", "带关联的 dataset-inspect 要写 sheet：关联得先说清主表是哪一张")
        return _inspect_joined(project_id, dataset_id, ddir, only, req.get("join"), model, profile,
                              req.get("sampleRows"))

    if not only:
        sheets = []
        for prof_sheet in profile.get("sheets") or []:
            model_sheet = semantic.find_sheet(model, prof_sheet.get("name")) or {}
            dims = semantic.authored_dimensions(model_sheet)
            ms = semantic.authored_measures(model_sheet)
            sheets.append({
                "name": prof_sheet.get("name"),
                "rowCount": prof_sheet.get("rowCount"),
                # `dateLike` 是**全物理列**的清单上多出来的一笔，设计器所有字段下拉都从这里取：
                # 「表头不一定叫日期」的落点就是它——判据看值不看名（`semantic.is_date_like`），
                # 与编译 SQL 时用的是同一条，所以给得出日期控件就一定存得下去。
                "columns": [{"name": c.get("name"), "type": c.get("type"),
                             "dateLike": semantic.is_date_like(c)}
                            for c in prof_sheet.get("columns") or []],
                # **只交表头那一批**（2026-10-17 用户口径：维度和指标来自数据源标题）。
                # `订单日期月/年/季/日` 这类轴名仍留在模型里（存量定义与下钻要用），
                # 但它们 `name != column`，不出现在这里。
                "dimensions": [d.get("name") for d in dims],
                # 维度名 → 类型/日期轴单位。**纯附加**：`dimensions` 那份名字清单原样保留，
                # 设计器据此决定某个字段能不能配日期控件、以及该渲染成月选择器还是日选择器。
                # 名字清单本身不带类型，而 `date_trunc` 的单位只此一处能拿到。
                # ⚠️ 这一份**含轴名**：日期链与存量轴名的选择器粒度都靠它。
                "dimensionKinds": _dimension_kinds(model_sheet, prof_sheet),
                "measures": [m.get("name") for m in ms],
                # 指标名 → 背后的物理列（表头）。设计器用它做「维度/指标互斥」：
                # 同一列选进了维度，指标下拉里就不许再出现（用户口径 2026-10-17）。
                # 旧模型没有 `sourceColumn` 时退回名字本身——新名字本来就是表头。
                "measureColumns": {m.get("name"): m.get("sourceColumn") or m.get("name") for m in ms},
            })
        return {"ok": True, "datasetId": dataset_id, "source": profile.get("importedAt"),
                "sheets": sheets}

    prof_sheet = next((s for s in profile.get("sheets") or [] if s.get("name") == only), None)
    model_sheet = semantic.find_sheet(model, only)
    if not prof_sheet or not model_sheet:
        return _err("SHEET_MISSING", f"数据集里没有 sheet「{only}」",
                    available=[s.get("name") for s in profile.get("sheets") or []])
    return {
        "ok": True, "datasetId": dataset_id, "sheet": only,
        "rowCount": prof_sheet.get("rowCount"),
        "columns": _with_datelike(prof_sheet),
        # 与概览同一口径：界面/AI 只看到表头那一批。
        "dimensions": semantic.authored_dimensions(model_sheet),
        "measures": semantic.authored_measures(model_sheet),
        "sampleRows": _sample_rows(prof_sheet, req.get("sampleRows")),
        "qualityIssues": prof_sheet.get("qualityIssues") or [],
    }
