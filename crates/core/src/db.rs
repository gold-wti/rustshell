use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Result;
use rusqlite::{params, Connection};
use uuid::Uuid;

use crate::crypto::Vault;
use crate::model::{
    AuthType, DbConnectionConfig, DbConnectionInput, DbType, HostConfig, HostInput, TransportMode,
};

pub struct Database {
    conn: Mutex<Connection>,
    vault: Vault,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl Database {
    pub fn open(path: impl AsRef<Path>, vault: Vault) -> Result<Self> {
        if let Some(parent) = path.as_ref().parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS hosts (
                id            TEXT PRIMARY KEY,
                group_name    TEXT NOT NULL DEFAULT '默认分组',
                name          TEXT NOT NULL,
                host          TEXT NOT NULL,
                port          INTEGER NOT NULL DEFAULT 22,
                username      TEXT NOT NULL,
                auth_type     TEXT NOT NULL,
                secret_enc    BLOB,
                key_path      TEXT,
                transport     TEXT NOT NULL DEFAULT 'direct',
                updated_at    INTEGER NOT NULL,
                deleted_at    INTEGER
            );
            CREATE TABLE IF NOT EXISTS command_history (
                id            TEXT PRIMARY KEY,
                host_id       TEXT,
                command       TEXT NOT NULL,
                cwd           TEXT,
                used_count    INTEGER NOT NULL DEFAULT 1,
                updated_at    INTEGER NOT NULL,
                deleted_at    INTEGER
            );
            CREATE TABLE IF NOT EXISTS host_groups (
                id            TEXT PRIMARY KEY,
                name          TEXT NOT NULL UNIQUE,
                updated_at    INTEGER NOT NULL,
                deleted_at    INTEGER
            );
            CREATE TABLE IF NOT EXISTS db_connections (
                id            TEXT PRIMARY KEY,
                name          TEXT NOT NULL,
                db_type       TEXT NOT NULL,
                host          TEXT NOT NULL,
                port          INTEGER NOT NULL,
                username      TEXT NOT NULL DEFAULT '',
                password_enc  BLOB,
                default_db    TEXT,
                ssh_host_id   TEXT,
                updated_at    INTEGER NOT NULL,
                deleted_at    INTEGER
            );
            CREATE TABLE IF NOT EXISTS known_hosts (
                host_port     TEXT PRIMARY KEY,
                fingerprint   TEXT NOT NULL,
                updated_at    INTEGER NOT NULL
            );
            ",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
            vault,
        })
    }

    /// 无缝将旧版固定密钥加密的凭据重加密迁移到新的每机随机密钥
    pub fn migrate_legacy_vault(&self, legacy_vault: &Vault) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        // 迁移 hosts.secret_enc
        {
            let mut stmt = conn.prepare("SELECT id, secret_enc FROM hosts WHERE secret_enc IS NOT NULL")?;
            let rows: Vec<(String, Vec<u8>)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .filter_map(std::result::Result::ok)
                .collect();
            for (id, blob) in rows {
                if self.vault.decrypt(&blob).is_err() {
                    if let Ok(plain) = legacy_vault.decrypt(&blob) {
                        let re_enc = self.vault.encrypt(&plain)?;
                        conn.execute(
                            "UPDATE hosts SET secret_enc = ?1 WHERE id = ?2",
                            params![re_enc, id],
                        )?;
                    }
                }
            }
        }
        // 迁移 db_connections.password_enc
        {
            let mut stmt = conn.prepare(
                "SELECT id, password_enc FROM db_connections WHERE password_enc IS NOT NULL",
            )?;
            let rows: Vec<(String, Vec<u8>)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .filter_map(std::result::Result::ok)
                .collect();
            for (id, blob) in rows {
                if self.vault.decrypt(&blob).is_err() {
                    if let Ok(plain) = legacy_vault.decrypt(&blob) {
                        let re_enc = self.vault.encrypt(&plain)?;
                        conn.execute(
                            "UPDATE db_connections SET password_enc = ?1 WHERE id = ?2",
                            params![re_enc, id],
                        )?;
                    }
                }
            }
        }
        Ok(())
    }

    /// TOFU 指纹校验：首次连接自动记录，已存在且一致返回 Ok(())，若指纹变更则返回错误拦截
    pub fn verify_or_trust_host_key(
        &self,
        host: &str,
        port: u16,
        fingerprint: &str,
    ) -> Result<()> {
        let key = format!("{host}:{port}");
        let conn = self.conn.lock().unwrap();
        let existing: Option<String> = conn
            .query_row(
                "SELECT fingerprint FROM known_hosts WHERE host_port = ?1",
                params![key],
                |r| r.get(0),
            )
            .ok();

        match existing {
            Some(saved) if saved == fingerprint => Ok(()),
            Some(saved) => Err(anyhow::anyhow!(
                "SSH 服务器指纹已变更（存在中间人风险）！\n原指纹: {saved}\n新指纹: {fingerprint}\n如确认服务器已重装系统，请在左侧主机右键「重置已信任指纹」后重连。"
            )),
            None => {
                conn.execute(
                    "INSERT INTO known_hosts (host_port, fingerprint, updated_at) VALUES (?1, ?2, ?3)",
                    params![key, fingerprint, now_ms()],
                )?;
                Ok(())
            }
        }
    }

    pub fn clear_host_fingerprint(&self, host: &str, port: u16) -> Result<()> {
        let key = format!("{host}:{port}");
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM known_hosts WHERE host_port = ?1", params![key])?;
        Ok(())
    }

    pub fn list_hosts(&self) -> Result<Vec<HostConfig>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, group_name, name, host, port, username, auth_type, key_path, transport, updated_at
             FROM hosts
             WHERE deleted_at IS NULL
             ORDER BY group_name ASC, name ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(HostConfig {
                id: row.get(0)?,
                group_name: row.get(1)?,
                name: row.get(2)?,
                host: row.get(3)?,
                port: row.get::<_, i64>(4)? as u16,
                username: row.get(5)?,
                auth_type: AuthType::from_str(&row.get::<_, String>(6)?),
                key_path: row.get(7)?,
                transport: TransportMode::from_str(&row.get::<_, String>(8)?),
                updated_at: row.get(9)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    }

    pub fn save_host(&self, input: HostInput) -> Result<HostConfig> {
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let updated_at = now_ms();
        let transport = input.transport.unwrap_or(TransportMode::Direct);
        let secret_enc = match input.secret.as_deref() {
            Some(s) if !s.is_empty() => Some(self.vault.encrypt(s)?),
            _ => None,
        };

        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO hosts (id, group_name, name, host, port, username, auth_type, secret_enc, key_path, transport, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)
             ON CONFLICT(id) DO UPDATE SET
                group_name = excluded.group_name,
                name = excluded.name,
                host = excluded.host,
                port = excluded.port,
                username = excluded.username,
                auth_type = excluded.auth_type,
                secret_enc = COALESCE(excluded.secret_enc, hosts.secret_enc),
                key_path = excluded.key_path,
                transport = excluded.transport,
                updated_at = excluded.updated_at,
                deleted_at = NULL",
            params![
                id,
                input.group_name,
                input.name,
                input.host,
                input.port as i64,
                input.username,
                input.auth_type.as_str(),
                secret_enc,
                input.key_path,
                transport.as_str(),
                updated_at
            ],
        )?;

        Ok(HostConfig {
            id,
            group_name: input.group_name,
            name: input.name,
            host: input.host,
            port: input.port,
            username: input.username,
            auth_type: input.auth_type,
            key_path: input.key_path,
            transport,
            updated_at,
        })
    }

    pub fn get_host_with_secret(&self, id: &str) -> Result<(HostConfig, Option<String>)> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, group_name, name, host, port, username, auth_type, secret_enc, key_path, transport, updated_at
             FROM hosts WHERE id = ?1 AND deleted_at IS NULL",
        )?;
        let (cfg, secret_blob): (HostConfig, Option<Vec<u8>>) = stmt.query_row(params![id], |row| {
            Ok((
                HostConfig {
                    id: row.get(0)?,
                    group_name: row.get(1)?,
                    name: row.get(2)?,
                    host: row.get(3)?,
                    port: row.get::<_, i64>(4)? as u16,
                    username: row.get(5)?,
                    auth_type: AuthType::from_str(&row.get::<_, String>(6)?),
                    key_path: row.get(8)?,
                    transport: TransportMode::from_str(&row.get::<_, String>(9)?),
                    updated_at: row.get(10)?,
                },
                row.get(7)?,
            ))
        })?;
        let secret = match secret_blob {
            Some(blob) => Some(self.vault.decrypt(&blob)?),
            None => None,
        };
        Ok((cfg, secret))
    }

    pub fn delete_host(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        conn.execute(
            "UPDATE hosts SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
            params![ts, id],
        )?;
        Ok(())
    }

    pub fn list_groups(&self) -> Result<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT name FROM host_groups WHERE deleted_at IS NULL
             UNION
             SELECT DISTINCT group_name FROM hosts WHERE deleted_at IS NULL
             ORDER BY 1 ASC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut groups = rows.collect::<std::result::Result<Vec<_>, _>>()?;
        if groups.is_empty() {
            groups.push("默认分组".to_string());
        }
        Ok(groups)
    }

    pub fn create_group(&self, name: &str) -> Result<()> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().unwrap();
        let id = Uuid::new_v4().to_string();
        let ts = now_ms();
        conn.execute(
            "INSERT INTO host_groups (id, name, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, NULL)
             ON CONFLICT(name) DO UPDATE SET updated_at = excluded.updated_at, deleted_at = NULL",
            params![id, trimmed, ts],
        )?;
        Ok(())
    }

    pub fn rename_group(&self, old_name: &str, new_name: &str) -> Result<()> {
        let new_trimmed = new_name.trim();
        if new_trimmed.is_empty() || old_name == new_trimmed {
            return Ok(());
        }
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        let id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO host_groups (id, name, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, NULL)
             ON CONFLICT(name) DO UPDATE SET updated_at = excluded.updated_at, deleted_at = NULL",
            params![id, new_trimmed, ts],
        )?;
        conn.execute(
            "UPDATE hosts SET group_name = ?1, updated_at = ?2 WHERE group_name = ?3 AND deleted_at IS NULL",
            params![new_trimmed, ts, old_name],
        )?;
        conn.execute(
            "UPDATE host_groups SET deleted_at = ?1, updated_at = ?1 WHERE name = ?2",
            params![ts, old_name],
        )?;
        Ok(())
    }

    pub fn delete_group(&self, name: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        // 删除分组时，其下主机归入默认分组避免数据丢失
        if name != "默认分组" {
            conn.execute(
                "UPDATE hosts SET group_name = '默认分组', updated_at = ?1 WHERE group_name = ?2 AND deleted_at IS NULL",
                params![ts, name],
            )?;
        }
        conn.execute(
            "UPDATE host_groups SET deleted_at = ?1, updated_at = ?1 WHERE name = ?2",
            params![ts, name],
        )?;
        Ok(())
    }

    pub fn move_host_group(&self, host_id: &str, group_name: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        conn.execute(
            "UPDATE hosts SET group_name = ?1, updated_at = ?2 WHERE id = ?3",
            params![group_name, ts, host_id],
        )?;
        Ok(())
    }

    pub fn list_db_connections(&self) -> Result<Vec<DbConnectionConfig>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, db_type, host, port, username, default_db, ssh_host_id, updated_at
             FROM db_connections
             WHERE deleted_at IS NULL
             ORDER BY name ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(DbConnectionConfig {
                id: row.get(0)?,
                name: row.get(1)?,
                db_type: DbType::from_str(&row.get::<_, String>(2)?),
                host: row.get(3)?,
                port: row.get::<_, i64>(4)? as u16,
                username: row.get(5)?,
                default_db: row.get(6)?,
                ssh_host_id: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    }

    pub fn save_db_connection(&self, input: DbConnectionInput) -> Result<DbConnectionConfig> {
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let updated_at = now_ms();
        let password_enc = match input.password.as_deref() {
            Some(s) if !s.is_empty() => Some(self.vault.encrypt(s)?),
            _ => None,
        };
        let default_db = input
            .default_db
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let ssh_host_id = input
            .ssh_host_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO db_connections (id, name, db_type, host, port, username, password_enc, default_db, ssh_host_id, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                db_type = excluded.db_type,
                host = excluded.host,
                port = excluded.port,
                username = excluded.username,
                password_enc = COALESCE(excluded.password_enc, db_connections.password_enc),
                default_db = excluded.default_db,
                ssh_host_id = excluded.ssh_host_id,
                updated_at = excluded.updated_at,
                deleted_at = NULL",
            params![
                id,
                input.name,
                input.db_type.as_str(),
                input.host,
                input.port as i64,
                input.username,
                password_enc,
                default_db,
                ssh_host_id,
                updated_at
            ],
        )?;

        Ok(DbConnectionConfig {
            id,
            name: input.name,
            db_type: input.db_type,
            host: input.host,
            port: input.port,
            username: input.username,
            default_db,
            ssh_host_id,
            updated_at,
        })
    }

    pub fn get_db_connection_with_secret(
        &self,
        id: &str,
    ) -> Result<(DbConnectionConfig, Option<String>)> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, db_type, host, port, username, password_enc, default_db, ssh_host_id, updated_at
             FROM db_connections WHERE id = ?1 AND deleted_at IS NULL",
        )?;
        let (cfg, pwd_blob): (DbConnectionConfig, Option<Vec<u8>>) =
            stmt.query_row(params![id], |row| {
                Ok((
                    DbConnectionConfig {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        db_type: DbType::from_str(&row.get::<_, String>(2)?),
                        host: row.get(3)?,
                        port: row.get::<_, i64>(4)? as u16,
                        username: row.get(5)?,
                        default_db: row.get(7)?,
                        ssh_host_id: row.get(8)?,
                        updated_at: row.get(9)?,
                    },
                    row.get(6)?,
                ))
            })?;
        let password = match pwd_blob {
            Some(blob) => Some(self.vault.decrypt(&blob)?),
            None => None,
        };
        Ok((cfg, password))
    }

    pub fn delete_db_connection(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        conn.execute(
            "UPDATE db_connections SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
            params![ts, id],
        )?;
        Ok(())
    }
}
