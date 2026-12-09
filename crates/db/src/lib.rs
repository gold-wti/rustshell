use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use dashmap::DashMap;
use finalshell_core::{DbConnectionConfig, DbType};
use finalshell_ssh::LocalTunnel;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPoolOptions, MySqlRow},
    postgres::{PgConnectOptions, PgPoolOptions, PgRow},
    Column, MySqlPool, PgPool, Row, TypeInfo, ValueRef,
};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
pub struct TableInfo {
    pub name: String,
    pub table_type: String,
    pub rows_estimate: Option<i64>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ColumnSchema {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub key: String,
    pub default_value: Option<String>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub affected_rows: u64,
    pub elapsed_ms: u64,
}

enum DbBackend {
    Mysql {
        pool: MySqlPool,
    },
    Postgres {
        base_host: String,
        base_port: u16,
        username: String,
        password: String,
        default_db: String,
        pools: DashMap<String, PgPool>,
    },
}

struct DbSession {
    backend: DbBackend,
    _tunnel: Option<LocalTunnel>,
}

#[derive(Default)]
pub struct DbManager {
    sessions: DashMap<String, Arc<DbSession>>,
}

impl DbManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn connect(
        &self,
        cfg: &DbConnectionConfig,
        password: Option<String>,
        tunnel: Option<LocalTunnel>,
    ) -> Result<String> {
        let (target_host, target_port) = match &tunnel {
            Some(t) => ("127.0.0.1".to_string(), t.local_port),
            None => (cfg.host.clone(), cfg.port),
        };
        let pwd = password.unwrap_or_default();

        let backend = match cfg.db_type {
            DbType::Mysql => {
                let mut opts = MySqlConnectOptions::new()
                    .host(&target_host)
                    .port(target_port)
                    .username(&cfg.username)
                    .password(&pwd);
                if let Some(db) = cfg.default_db.as_deref().filter(|s| !s.is_empty()) {
                    opts = opts.database(db);
                }
                let pool = MySqlPoolOptions::new()
                    .max_connections(4)
                    .acquire_timeout(Duration::from_secs(12))
                    .connect_with(opts)
                    .await?;
                DbBackend::Mysql { pool }
            }
            DbType::Postgres => {
                let default_db = cfg
                    .default_db
                    .clone()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "postgres".to_string());
                let opts = PgConnectOptions::new()
                    .host(&target_host)
                    .port(target_port)
                    .username(&cfg.username)
                    .password(&pwd)
                    .database(&default_db);
                let pool = PgPoolOptions::new()
                    .max_connections(4)
                    .acquire_timeout(Duration::from_secs(12))
                    .connect_with(opts)
                    .await?;
                let pools = DashMap::new();
                pools.insert(default_db.clone(), pool);
                DbBackend::Postgres {
                    base_host: target_host,
                    base_port: target_port,
                    username: cfg.username.clone(),
                    password: pwd,
                    default_db,
                    pools,
                }
            }
            DbType::Redis => {
                return Err(anyhow!("Redis 支持将在 Phase 2 接入"));
            }
        };

        let session_id = Uuid::new_v4().to_string();
        self.sessions.insert(
            session_id.clone(),
            Arc::new(DbSession {
                backend,
                _tunnel: tunnel,
            }),
        );
        Ok(session_id)
    }

    pub async fn disconnect(&self, session_id: &str) {
        if let Some((_, session)) = self.sessions.remove(session_id) {
            match &session.backend {
                DbBackend::Mysql { pool } => pool.close().await,
                DbBackend::Postgres { pools, .. } => {
                    for entry in pools.iter() {
                        entry.value().close().await;
                    }
                }
            }
        }
    }

    /// 锁屏或退出时主动关闭所有数据库连接池与关联的本地 SSH 转发隧道
    pub async fn disconnect_all(&self) {
        let ids: Vec<String> = self.sessions.iter().map(|e| e.key().clone()).collect();
        for id in ids {
            self.disconnect(&id).await;
        }
    }

    fn get_session(&self, session_id: &str) -> Result<Arc<DbSession>> {
        self.sessions
            .get(session_id)
            .map(|e| Arc::clone(e.value()))
            .ok_or_else(|| anyhow!("数据库会话不存在或已断开"))
    }

    async fn pg_pool_for(&self, session: &DbSession, database: Option<&str>) -> Result<PgPool> {
        let DbBackend::Postgres {
            base_host,
            base_port,
            username,
            password,
            default_db,
            pools,
        } = &session.backend
        else {
            return Err(anyhow!("not a postgres session"));
        };

        let target_db = database
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_db.as_str());

        if let Some(existing) = pools.get(target_db) {
            return Ok(existing.value().clone());
        }

        let opts = PgConnectOptions::new()
            .host(base_host)
            .port(*base_port)
            .username(username)
            .password(password)
            .database(target_db);
        let pool = PgPoolOptions::new()
            .max_connections(3)
            .acquire_timeout(Duration::from_secs(10))
            .connect_with(opts)
            .await?;
        pools.insert(target_db.to_string(), pool.clone());
        Ok(pool)
    }

    pub async fn list_databases(&self, session_id: &str) -> Result<Vec<String>> {
        let session = self.get_session(session_id)?;
        match &session.backend {
            DbBackend::Mysql { pool } => {
                let rows = sqlx::query("SHOW DATABASES").fetch_all(pool).await?;
                Ok(rows
                    .into_iter()
                    .filter_map(|r| r.try_get::<String, _>(0).ok())
                    .collect())
            }
            DbBackend::Postgres { .. } => {
                let pool = self.pg_pool_for(&session, None).await?;
                let rows = sqlx::query(
                    "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname",
                )
                .fetch_all(&pool)
                .await?;
                Ok(rows
                    .into_iter()
                    .filter_map(|r| r.try_get::<String, _>(0).ok())
                    .collect())
            }
        }
    }

    pub async fn list_tables(
        &self,
        session_id: &str,
        database: &str,
    ) -> Result<Vec<TableInfo>> {
        let session = self.get_session(session_id)?;
        match &session.backend {
            DbBackend::Mysql { pool } => {
                let rows = sqlx::query(
                    "SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS, TABLE_COMMENT
                     FROM information_schema.TABLES
                     WHERE TABLE_SCHEMA = ?
                     ORDER BY TABLE_NAME",
                )
                .bind(database)
                .fetch_all(pool)
                .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| TableInfo {
                        name: decode_mysql_string(&r, 0).unwrap_or_default(),
                        table_type: decode_mysql_string(&r, 1).unwrap_or_default(),
                        rows_estimate: r.try_get::<i64, _>(2).ok().or_else(|| {
                            r.try_get::<u64, _>(2).ok().map(|v| v as i64)
                        }),
                        comment: decode_mysql_string(&r, 3).filter(|s| !s.is_empty()),
                    })
                    .collect())
            }
            DbBackend::Postgres { .. } => {
                let pool = self.pg_pool_for(&session, Some(database)).await?;
                let rows = sqlx::query(
                    "SELECT t.table_name, t.table_type,
                            COALESCE(c.reltuples::bigint, 0) AS est_rows
                     FROM information_schema.tables t
                     LEFT JOIN pg_class c ON c.relname = t.table_name
                     LEFT JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = t.table_schema
                     WHERE t.table_schema = 'public'
                     ORDER BY t.table_name",
                )
                .fetch_all(&pool)
                .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| TableInfo {
                        name: r.try_get::<String, _>(0).unwrap_or_default(),
                        table_type: r.try_get::<String, _>(1).unwrap_or_default(),
                        rows_estimate: r.try_get::<i64, _>(2).ok(),
                        comment: None,
                    })
                    .collect())
            }
        }
    }

    pub async fn table_schema(
        &self,
        session_id: &str,
        database: &str,
        table: &str,
    ) -> Result<Vec<ColumnSchema>> {
        let session = self.get_session(session_id)?;
        match &session.backend {
            DbBackend::Mysql { pool } => {
                let rows = sqlx::query(
                    "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, COLUMN_COMMENT
                     FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
                     ORDER BY ORDINAL_POSITION",
                )
                .bind(database)
                .bind(table)
                .fetch_all(pool)
                .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| ColumnSchema {
                        name: decode_mysql_string(&r, 0).unwrap_or_default(),
                        data_type: decode_mysql_string(&r, 1).unwrap_or_default(),
                        nullable: decode_mysql_string(&r, 2)
                            .map(|s| s.eq_ignore_ascii_case("YES"))
                            .unwrap_or(true),
                        key: decode_mysql_string(&r, 3).unwrap_or_default(),
                        default_value: decode_mysql_string(&r, 4),
                        comment: decode_mysql_string(&r, 5).filter(|s| !s.is_empty()),
                    })
                    .collect())
            }
            DbBackend::Postgres { .. } => {
                let pool = self.pg_pool_for(&session, Some(database)).await?;
                let rows = sqlx::query(
                    "SELECT c.column_name,
                            c.data_type,
                            c.is_nullable,
                            CASE WHEN tc.constraint_type = 'PRIMARY KEY' THEN 'PRI' ELSE '' END AS col_key,
                            c.column_default
                     FROM information_schema.columns c
                     LEFT JOIN information_schema.key_column_usage kcu
                       ON c.table_schema = kcu.table_schema
                      AND c.table_name = kcu.table_name
                      AND c.column_name = kcu.column_name
                     LEFT JOIN information_schema.table_constraints tc
                       ON kcu.constraint_name = tc.constraint_name
                      AND tc.constraint_type = 'PRIMARY KEY'
                     WHERE c.table_schema = 'public' AND c.table_name = $1
                     ORDER BY c.ordinal_position",
                )
                .bind(table)
                .fetch_all(&pool)
                .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| ColumnSchema {
                        name: r.try_get::<String, _>(0).unwrap_or_default(),
                        data_type: r.try_get::<String, _>(1).unwrap_or_default(),
                        nullable: r
                            .try_get::<String, _>(2)
                            .map(|s| s.eq_ignore_ascii_case("YES"))
                            .unwrap_or(true),
                        key: r.try_get::<String, _>(3).unwrap_or_default(),
                        default_value: r.try_get::<Option<String>, _>(4).ok().flatten(),
                        comment: None,
                    })
                    .collect())
            }
        }
    }

    pub async fn execute_sql(
        &self,
        session_id: &str,
        database: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult> {
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Err(anyhow!("SQL 语句不能为空"));
        }

        let session = self.get_session(session_id)?;
        let start = Instant::now();
        let is_query = starts_with_query_keyword(trimmed);

        match &session.backend {
            DbBackend::Mysql { pool } => {
                let mut conn = pool.acquire().await?;
                if let Some(db) = database.map(str::trim).filter(|s| !s.is_empty()) {
                    let use_sql = format!("USE `{}`", db.replace('`', "``"));
                    sqlx::query(&use_sql).execute(&mut *conn).await?;
                }
                if is_query {
                    let rows = sqlx::query(trimmed).fetch_all(&mut *conn).await?;
                    let columns = rows
                        .first()
                        .map(|r| r.columns().iter().map(|c| c.name().to_string()).collect())
                        .unwrap_or_default();
                    let decoded_rows = rows
                        .iter()
                        .map(|r| {
                            (0..r.columns().len())
                                .map(|i| decode_mysql_value(r, i))
                                .collect()
                        })
                        .collect();
                    Ok(QueryResult {
                        columns,
                        rows: decoded_rows,
                        affected_rows: rows.len() as u64,
                        elapsed_ms: start.elapsed().as_millis() as u64,
                    })
                } else {
                    let done = sqlx::query(trimmed).execute(&mut *conn).await?;
                    Ok(QueryResult {
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected_rows: done.rows_affected(),
                        elapsed_ms: start.elapsed().as_millis() as u64,
                    })
                }
            }
            DbBackend::Postgres { .. } => {
                let pool = self.pg_pool_for(&session, database).await?;
                if is_query {
                    let rows = sqlx::query(trimmed).fetch_all(&pool).await?;
                    let columns = rows
                        .first()
                        .map(|r| r.columns().iter().map(|c| c.name().to_string()).collect())
                        .unwrap_or_default();
                    let decoded_rows = rows
                        .iter()
                        .map(|r| {
                            (0..r.columns().len())
                                .map(|i| decode_pg_value(r, i))
                                .collect()
                        })
                        .collect();
                    Ok(QueryResult {
                        columns,
                        rows: decoded_rows,
                        affected_rows: rows.len() as u64,
                        elapsed_ms: start.elapsed().as_millis() as u64,
                    })
                } else {
                    let done = sqlx::query(trimmed).execute(&pool).await?;
                    Ok(QueryResult {
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected_rows: done.rows_affected(),
                        elapsed_ms: start.elapsed().as_millis() as u64,
                    })
                }
            }
        }
    }
}

fn starts_with_query_keyword(sql: &str) -> bool {
    let upper = sql
        .trim_start_matches(|c: char| c.is_whitespace() || c == '(')
        .to_ascii_uppercase();
    [
        "SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "WITH", "VALUES", "TABLE",
    ]
    .iter()
    .any(|kw| upper.starts_with(kw))
}

fn decode_mysql_string(row: &MySqlRow, idx: usize) -> Option<String> {
    if let Ok(raw) = row.try_get_raw(idx) {
        if raw.is_null() {
            return None;
        }
    }
    row.try_get::<String, _>(idx).ok().or_else(|| {
        row.try_get::<Vec<u8>, _>(idx)
            .ok()
            .map(|b| String::from_utf8_lossy(&b).into_owned())
    })
}

fn decode_mysql_value(row: &MySqlRow, idx: usize) -> Value {
    if let Ok(raw) = row.try_get_raw(idx) {
        if raw.is_null() {
            return Value::Null;
        }
    }
    let type_name = row.columns()[idx].type_info().name();
    match type_name {
        "BOOLEAN" => row
            .try_get::<bool, _>(idx)
            .map(Value::Bool)
            .unwrap_or(Value::Null),
        "TINYINT" | "SMALLINT" | "MEDIUMINT" | "INT" | "BIGINT" => row
            .try_get::<i64, _>(idx)
            .map(|v| json!(v))
            .or_else(|_| row.try_get::<u64, _>(idx).map(|v| json!(v)))
            .unwrap_or(Value::Null),
        "TINYINT UNSIGNED"
        | "SMALLINT UNSIGNED"
        | "MEDIUMINT UNSIGNED"
        | "INT UNSIGNED"
        | "BIGINT UNSIGNED" => row
            .try_get::<u64, _>(idx)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
        "FLOAT" | "DOUBLE" => row
            .try_get::<f64, _>(idx)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
        "JSON" => row
            .try_get::<Value, _>(idx)
            .unwrap_or_else(|_| decode_mysql_fallback(row, idx)),
        "DATETIME" => row
            .try_get::<chrono::NaiveDateTime, _>(idx)
            .map(|d| Value::String(d.format("%Y-%m-%d %H:%M:%S").to_string()))
            .unwrap_or_else(|_| decode_mysql_fallback(row, idx)),
        "TIMESTAMP" => row
            .try_get::<chrono::DateTime<chrono::Utc>, _>(idx)
            .map(|d| Value::String(d.format("%Y-%m-%d %H:%M:%S UTC").to_string()))
            .unwrap_or_else(|_| decode_mysql_fallback(row, idx)),
        "DATE" => row
            .try_get::<chrono::NaiveDate, _>(idx)
            .map(|d| Value::String(d.to_string()))
            .unwrap_or_else(|_| decode_mysql_fallback(row, idx)),
        "TIME" => row
            .try_get::<chrono::NaiveTime, _>(idx)
            .map(|d| Value::String(d.to_string()))
            .unwrap_or_else(|_| decode_mysql_fallback(row, idx)),
        _ => decode_mysql_fallback(row, idx),
    }
}

fn decode_mysql_fallback(row: &MySqlRow, idx: usize) -> Value {
    if let Ok(s) = row.try_get::<String, _>(idx) {
        return Value::String(s);
    }
    if let Ok(bytes) = row.try_get::<Vec<u8>, _>(idx) {
        return match String::from_utf8(bytes) {
            Ok(s) => Value::String(s),
            Err(e) => Value::String(format!("<BLOB {} bytes>", e.into_bytes().len())),
        };
    }
    Value::String("<unsupported>".to_string())
}

fn decode_pg_value(row: &PgRow, idx: usize) -> Value {
    if let Ok(raw) = row.try_get_raw(idx) {
        if raw.is_null() {
            return Value::Null;
        }
    }
    let type_name = row.columns()[idx].type_info().name();
    match type_name {
        "BOOL" => row
            .try_get::<bool, _>(idx)
            .map(Value::Bool)
            .unwrap_or(Value::Null),
        "INT2" => row
            .try_get::<i16, _>(idx)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
        "INT4" => row
            .try_get::<i32, _>(idx)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
        "INT8" => row
            .try_get::<i64, _>(idx)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
        "FLOAT4" => row
            .try_get::<f32, _>(idx)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
        "FLOAT8" => row
            .try_get::<f64, _>(idx)
            .map(|v| json!(v))
            .unwrap_or(Value::Null),
        "JSON" | "JSONB" => row
            .try_get::<Value, _>(idx)
            .unwrap_or_else(|_| decode_pg_fallback(row, idx)),
        "TIMESTAMPTZ" => row
            .try_get::<chrono::DateTime<chrono::Utc>, _>(idx)
            .map(|d| Value::String(d.format("%Y-%m-%d %H:%M:%S UTC").to_string()))
            .unwrap_or_else(|_| decode_pg_fallback(row, idx)),
        "TIMESTAMP" => row
            .try_get::<chrono::NaiveDateTime, _>(idx)
            .map(|d| Value::String(d.format("%Y-%m-%d %H:%M:%S").to_string()))
            .unwrap_or_else(|_| decode_pg_fallback(row, idx)),
        "DATE" => row
            .try_get::<chrono::NaiveDate, _>(idx)
            .map(|d| Value::String(d.to_string()))
            .unwrap_or_else(|_| decode_pg_fallback(row, idx)),
        "TIME" => row
            .try_get::<chrono::NaiveTime, _>(idx)
            .map(|d| Value::String(d.to_string()))
            .unwrap_or_else(|_| decode_pg_fallback(row, idx)),
        "BYTEA" => row
            .try_get::<Vec<u8>, _>(idx)
            .map(|b| Value::String(format!("<BYTEA {} bytes>", b.len())))
            .unwrap_or(Value::Null),
        _ => decode_pg_fallback(row, idx),
    }
}

fn decode_pg_fallback(row: &PgRow, idx: usize) -> Value {
    if let Ok(s) = row.try_get::<String, _>(idx) {
        return Value::String(s);
    }
    Value::String("<unsupported>".to_string())
}
