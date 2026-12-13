use rusqlite::{params, Connection};
use std::sync::Mutex;

/// SQLite 存储：单表 id + 整行 JSON（对齐 API PgStore 语义）。
/// 表：runs / files / projects / conversations。
pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
    pub fn new(path: &str) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| e.to_string())?;
        let db = Db {
            conn: Mutex::new(conn),
        };
        db.init()?;
        Ok(db)
    }

    fn init(&self) -> Result<(), String> {
        for entity in ["runs", "files", "projects", "conversations", "companion-conversations", "file-versions"] {
            let sql = format!(
                "CREATE TABLE IF NOT EXISTS \"{entity}\" (id TEXT PRIMARY KEY, data TEXT NOT NULL)"
            );
            self.conn
                .lock()
                .unwrap()
                .execute(&sql, [])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn create(&self, entity: &str, id: &str, data: &str) -> Result<(), String> {
        self.conn
            .lock()
            .unwrap()
            .execute(
                &format!("INSERT INTO \"{entity}\" (id, data) VALUES (?1, ?2)"),
                params![id, data],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 合并 WAL 进主库（导出数据前调用，保证 db 主文件包含最新数据；WAL 为空后只拷主文件即可）
    pub fn checkpoint(&self) -> Result<(), String> {
        self.conn
            .lock()
            .unwrap()
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .map_err(|e| e.to_string())
    }

    pub fn get(&self, entity: &str, id: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(&format!("SELECT data FROM \"{entity}\" WHERE id = ?1"))
            .map_err(|e| e.to_string())?;
        let mut rows = stmt
            .query(params![id])
            .map_err(|e| e.to_string())?;
        match rows.next().map_err(|e| e.to_string())? {
            Some(row) => Ok(Some(row.get(0).map_err(|e| e.to_string())?)),
            None => Ok(None),
        }
    }

    pub fn update(&self, entity: &str, id: &str, data: &str) -> Result<(), String> {
        self.conn
            .lock()
            .unwrap()
            .execute(
                &format!("UPDATE \"{entity}\" SET data = ?1 WHERE id = ?2"),
                params![data, id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete(&self, entity: &str, id: &str) -> Result<(), String> {
        self.conn
            .lock()
            .unwrap()
            .execute(
                &format!("DELETE FROM \"{entity}\" WHERE id = ?1"),
                params![id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list(&self, entity: &str) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(&format!("SELECT data FROM \"{entity}\""))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// JSON 数值字段原子累加（incrementNumber；与 API PgStore 同语义）
    pub fn increment_number(&self, entity: &str, id: &str, field: &str, delta: i64) -> Result<i64, String> {        let conn = self.conn.lock().unwrap();
        let data: Option<String> = conn
            .query_row(
                &format!("SELECT data FROM \"{entity}\" WHERE id = ?1"),
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(data) = data else {
            return Err("record not found".into());
        };
        let mut v: serde_json::Value =
            serde_json::from_str(&data).map_err(|e| e.to_string())?;
        let cur = v[field].as_i64().unwrap_or(0);
        v[field] = serde_json::Value::from(cur + delta);
        conn.execute(
            &format!("UPDATE \"{entity}\" SET data = ?1 WHERE id = ?2"),
            params![v.to_string(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(cur + delta)
    }

    /// 数据目录迁移：把当前库一致备份到 dst_path，并在备份副本上把 old_dir 前缀重写为 new_dir
    /// （records 里存的绝对路径指向旧根，搬移后必须指向新根）。全程持 conn 锁（一致快照，
    /// 防迁移中并发写）；备份 API 自带 WAL 感知，无需手动 checkpoint。活库本身不动。
    pub fn migrate_data_dir(&self, dst_path: &str, old_dir: &str, new_dir: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        // rusqlite 0.32 的 backup 是便捷方法：直接跑完（含 WAL 已提交帧）并返回 Result<()>
        conn.backup(rusqlite::DatabaseName::Main, dst_path, None)
            .map_err(|e| e.to_string())?;
        let new_conn = rusqlite::Connection::open(dst_path).map_err(|e| e.to_string())?;
        for entity in ["runs", "files", "projects", "conversations", "companion-conversations", "file-versions"] {
            let rows: Vec<(String, String)> = {
                let mut stmt = new_conn
                    .prepare(&format!("SELECT id, data FROM \"{entity}\""))
                    .map_err(|e| e.to_string())?;
                let mapped = stmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                for r in mapped {
                    out.push(r.map_err(|e| e.to_string())?);
                }
                out
            };
            for (id, data) in rows {
                if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&data) {
                    if rewrite_json(&mut v, old_dir, new_dir) {
                        new_conn
                            .execute(
                                &format!("UPDATE \"{entity}\" SET data=?1 WHERE id=?2"),
                                params![v.to_string(), id],
                            )
                            .map_err(|e| e.to_string())?;
                    }
                }
            }
        }
        drop(new_conn); // 释放新 db 文件锁
        Ok(())
    }
}

/// rusqlite `OptionalExtension`（query_row 无行时不报错）
trait OptionalExtension<T> {
    fn optional(self) -> Result<Option<T>, rusqlite::Error>;
}
impl<T> OptionalExtension<T> for Result<T, rusqlite::Error> {
    fn optional(self) -> Result<Option<T>, rusqlite::Error> {
        match self {
            Ok(v) => Ok(Some(v)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e),
        }
    }
}

/// 递归把 JSON 里以 old_dir 为前缀的字符串路径重写为 new_dir；返回是否有改动。
fn rewrite_json(v: &mut serde_json::Value, old_dir: &str, new_dir: &str) -> bool {
    match v {
        serde_json::Value::String(s) => {
            if let Some(rewritten) = rewrite_path_prefix(s, old_dir, new_dir) {
                *s = rewritten;
                true
            } else {
                false
            }
        }
        serde_json::Value::Array(arr) => {
            let mut changed = false;
            for item in arr.iter_mut() {
                if rewrite_json(item, old_dir, new_dir) {
                    changed = true;
                }
            }
            changed
        }
        serde_json::Value::Object(map) => {
            let mut changed = false;
            for val in map.values_mut() {
                if rewrite_json(val, old_dir, new_dir) {
                    changed = true;
                }
            }
            changed
        }
        _ => false,
    }
}

fn trim_trailing_sep(s: &str) -> String {
    s.trim_end_matches(|c| c == '\\' || c == '/').to_string()
}

/// 把 s 中匹配 old_dir 前缀的部分替换为 new_dir。
/// 大小写不敏感、`/`归一为`\`、只匹配路径分量边界（old_dir 后必须是 `\` 或串尾），
/// 按 char 数重建（防非 ASCII 路径段被切坏）。
fn rewrite_path_prefix(s: &str, old_dir: &str, new_dir: &str) -> Option<String> {
    let old = trim_trailing_sep(old_dir);
    let new = trim_trailing_sep(new_dir);
    let norm = |x: &str| x.chars().map(|c| if c == '/' { '\\' } else { c.to_ascii_lowercase() }).collect::<String>();
    let s_norm = norm(s);
    let old_norm = norm(&old);
    if !s_norm.starts_with(&old_norm) {
        return None;
    }
    let rest: String = s.chars().skip(old.chars().count()).collect();
    if !rest.is_empty() && !rest.starts_with('\\') && !rest.starts_with('/') {
        return None; // 分量边界：old_dir 后必须是分隔符
    }
    Some(format!("{new}{rest}"))
}
