use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::crypto::{secure_remove_file, set_owner_only_permissions, Vault};
use crate::model::{
    AuthType, DbConnectionConfig, DbConnectionInput, DbType, HostConfig, HostInput, TransportMode,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HostPayload {
    group_name: String,
    name: String,
    host: String,
    port: u16,
    username: String,
    auth_type: AuthType,
    secret: Option<String>,
    key_path: Option<String>,
    transport: TransportMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GroupPayload {
    name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DbConnPayload {
    name: String,
    db_type: DbType,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    default_db: Option<String>,
    ssh_host_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KnownHostPayload {
    host: String,
    port: u16,
    fingerprint: String,
}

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

const ENCRYPTED_SCHEMA: &str = "
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS hosts_enc (
    id          TEXT PRIMARY KEY,
    payload_enc BLOB NOT NULL,
    updated_at  INTEGER NOT NULL,
    deleted_at  INTEGER
);
CREATE TABLE IF NOT EXISTS host_groups_enc (
    id          TEXT PRIMARY KEY,
    name_hash   TEXT NOT NULL UNIQUE,
    payload_enc BLOB NOT NULL,
    updated_at  INTEGER NOT NULL,
    deleted_at  INTEGER
);
CREATE TABLE IF NOT EXISTS db_connections_enc (
    id          TEXT PRIMARY KEY,
    payload_enc BLOB NOT NULL,
    updated_at  INTEGER NOT NULL,
    deleted_at  INTEGER
);
CREATE TABLE IF NOT EXISTS known_hosts_enc (
    host_hash   TEXT PRIMARY KEY,
    payload_enc BLOB NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS command_history_enc (
    id          TEXT PRIMARY KEY,
    payload_enc BLOB NOT NULL,
    updated_at  INTEGER NOT NULL,
    deleted_at  INTEGER
);
CREATE TABLE IF NOT EXISTS app_meta_enc (
    key         TEXT PRIMARY KEY,
    payload_enc BLOB NOT NULL,
    updated_at  INTEGER NOT NULL
);
";

impl Database {
    pub fn open(path: impl AsRef<Path>, vault: Vault) -> Result<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        // 若检测到旧版明文表，执行一次性原子迁移到全新加密库文件，彻底清除历史明文 SQLite 页面与 WAL 残留
        if path.exists() && has_legacy_plaintext_tables(path)? {
            migrate_plaintext_db_atomically(path, &vault)?;
        }

        let conn = Connection::open(path)?;
        conn.execute_batch(ENCRYPTED_SCHEMA)?;
        set_owner_only_permissions(path);
        set_owner_only_permissions(Path::new(&format!("{}-wal", path.display())));
        set_owner_only_permissions(Path::new(&format!("{}-shm", path.display())));
        Ok(Self {
            conn: Mutex::new(conn),
            vault,
        })
    }

    pub fn vault(&self) -> &Vault {
        &self.vault
    }

    fn encrypt_json<T: Serialize>(&self, value: &T, aad: &str) -> Result<Vec<u8>> {
        let bytes = serde_json::to_vec(value)?;
        self.vault.encrypt_with_aad(&bytes, aad.as_bytes())
    }

    fn decrypt_json<T: for<'de> Deserialize<'de>>(&self, blob: &[u8], aad: &str) -> Result<T> {
        let bytes = self.vault.decrypt_with_aad(blob, aad.as_bytes())?;
        serde_json::from_slice(&bytes).map_err(|e| anyhow!("decrypt json failed: {e}"))
    }

    /// TOFU 指纹校验：host:port 使用 HMAC-SHA256 盲索引，指纹与地址全部 AES-256-GCM 加密存储
    pub fn verify_or_trust_host_key(
        &self,
        host: &str,
        port: u16,
        fingerprint: &str,
    ) -> Result<()> {
        let host_port = format!("{host}:{port}");
        let host_hash = self.vault.blind_index("known_host", &host_port);
        let conn = self.conn.lock().unwrap();
        let existing_blob: Option<Vec<u8>> = conn
            .query_row(
                "SELECT payload_enc FROM known_hosts_enc WHERE host_hash = ?1",
                params![host_hash],
                |r| r.get(0),
            )
            .ok();

        match existing_blob {
            Some(blob) => {
                let saved: KnownHostPayload = self.decrypt_json(&blob, &host_hash)?;
                if saved.fingerprint == fingerprint {
                    Ok(())
                } else {
                    Err(anyhow!(
                        "SSH 服务器指纹已变更（存在中间人风险）！\n原指纹: {}\n新指纹: {fingerprint}\n如确认服务器已重装系统，请在左侧主机右键「重置已信任指纹」后重连。",
                        saved.fingerprint
                    ))
                }
            }
            None => {
                let payload = KnownHostPayload {
                    host: host.to_string(),
                    port,
                    fingerprint: fingerprint.to_string(),
                };
                let enc = self.encrypt_json(&payload, &host_hash)?;
                conn.execute(
                    "INSERT INTO known_hosts_enc (host_hash, payload_enc, updated_at) VALUES (?1, ?2, ?3)",
                    params![host_hash, enc, now_ms()],
                )?;
                Ok(())
            }
        }
    }

    pub fn clear_host_fingerprint(&self, host: &str, port: u16) -> Result<()> {
        let host_port = format!("{host}:{port}");
        let host_hash = self.vault.blind_index("known_host", &host_port);
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM known_hosts_enc WHERE host_hash = ?1",
            params![host_hash],
        )?;
        Ok(())
    }

    pub fn list_hosts(&self) -> Result<Vec<HostConfig>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, payload_enc, updated_at FROM hosts_enc WHERE deleted_at IS NULL",
        )?;
        let raw_rows: Vec<(String, Vec<u8>, i64)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut hosts = Vec::with_capacity(raw_rows.len());
        for (id, blob, updated_at) in raw_rows {
            let p: HostPayload = self.decrypt_json(&blob, &id)?;
            hosts.push(HostConfig {
                id,
                group_name: p.group_name,
                name: p.name,
                host: p.host,
                port: p.port,
                username: p.username,
                auth_type: p.auth_type,
                key_path: p.key_path,
                transport: p.transport,
                updated_at,
            });
        }
        hosts.sort_by(|a, b| {
            a.group_name
                .cmp(&b.group_name)
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(hosts)
    }

    pub fn save_host(&self, input: HostInput) -> Result<HostConfig> {
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let updated_at = now_ms();
        let transport = input.transport.unwrap_or(TransportMode::Direct);
        let conn = self.conn.lock().unwrap();

        // 若编辑时未传新密码/私钥，保留原记录的密文凭据
        let existing_secret: Option<String> = conn
            .query_row(
                "SELECT payload_enc FROM hosts_enc WHERE id = ?1",
                params![id],
                |r| r.get::<_, Vec<u8>>(0),
            )
            .ok()
            .and_then(|blob| self.decrypt_json::<HostPayload>(&blob, &id).ok())
            .and_then(|p| p.secret);

        let secret = match input.secret {
            Some(s) if !s.is_empty() => Some(s),
            _ => existing_secret,
        };

        let payload = HostPayload {
            group_name: input.group_name.clone(),
            name: input.name.clone(),
            host: input.host.clone(),
            port: input.port,
            username: input.username.clone(),
            auth_type: input.auth_type.clone(),
            secret,
            key_path: input.key_path.clone(),
            transport: transport.clone(),
        };
        let enc = self.encrypt_json(&payload, &id)?;

        conn.execute(
            "INSERT INTO hosts_enc (id, payload_enc, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, NULL)
             ON CONFLICT(id) DO UPDATE SET
                payload_enc = excluded.payload_enc,
                updated_at = excluded.updated_at,
                deleted_at = NULL",
            params![id, enc, updated_at],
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
        let (blob, updated_at): (Vec<u8>, i64) = conn.query_row(
            "SELECT payload_enc, updated_at FROM hosts_enc WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let p: HostPayload = self.decrypt_json(&blob, id)?;
        let cfg = HostConfig {
            id: id.to_string(),
            group_name: p.group_name,
            name: p.name,
            host: p.host,
            port: p.port,
            username: p.username,
            auth_type: p.auth_type,
            key_path: p.key_path,
            transport: p.transport,
            updated_at,
        };
        Ok((cfg, p.secret))
    }

    pub fn delete_host(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        conn.execute(
            "UPDATE hosts_enc SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
            params![ts, id],
        )?;
        Ok(())
    }

    pub fn list_groups(&self) -> Result<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut set = BTreeSet::new();

        {
            let mut stmt = conn.prepare(
                "SELECT id, payload_enc FROM host_groups_enc WHERE deleted_at IS NULL",
            )?;
            let rows: Vec<(String, Vec<u8>)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for (id, blob) in rows {
                if let Ok(p) = self.decrypt_json::<GroupPayload>(&blob, &id) {
                    if !p.name.is_empty() {
                        set.insert(p.name);
                    }
                }
            }
        }

        {
            let mut stmt = conn.prepare(
                "SELECT id, payload_enc FROM hosts_enc WHERE deleted_at IS NULL",
            )?;
            let rows: Vec<(String, Vec<u8>)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for (id, blob) in rows {
                if let Ok(p) = self.decrypt_json::<HostPayload>(&blob, &id) {
                    if !p.group_name.is_empty() {
                        set.insert(p.group_name);
                    }
                }
            }
        }

        let mut groups: Vec<String> = set.into_iter().collect();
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
        self.upsert_group_locked(&conn, trimmed, now_ms())
    }

    fn upsert_group_locked(&self, conn: &Connection, name: &str, ts: i64) -> Result<()> {
        let name_hash = self.vault.blind_index("host_group", name);
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT id FROM host_groups_enc WHERE name_hash = ?1",
                params![name_hash],
                |r| r.get(0),
            )
            .ok();
        let id = existing_id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let enc = self.encrypt_json(
            &GroupPayload {
                name: name.to_string(),
            },
            &id,
        )?;
        conn.execute(
            "INSERT INTO host_groups_enc (id, name_hash, payload_enc, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, NULL)
             ON CONFLICT(name_hash) DO UPDATE SET
                payload_enc = excluded.payload_enc,
                updated_at = excluded.updated_at,
                deleted_at = NULL",
            params![id, name_hash, enc, ts],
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
        self.upsert_group_locked(&conn, new_trimmed, ts)?;

        // 更新所有属于 old_name 的主机
        let rows: Vec<(String, Vec<u8>)> = {
            let mut stmt = conn.prepare(
                "SELECT id, payload_enc FROM hosts_enc WHERE deleted_at IS NULL",
            )?;
            let mapped = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()?
        };
        for (id, blob) in rows {
            if let Ok(mut p) = self.decrypt_json::<HostPayload>(&blob, &id) {
                if p.group_name == old_name {
                    p.group_name = new_trimmed.to_string();
                    let enc = self.encrypt_json(&p, &id)?;
                    conn.execute(
                        "UPDATE hosts_enc SET payload_enc = ?1, updated_at = ?2 WHERE id = ?3",
                        params![enc, ts, id],
                    )?;
                }
            }
        }

        let old_hash = self.vault.blind_index("host_group", old_name);
        conn.execute(
            "UPDATE host_groups_enc SET deleted_at = ?1, updated_at = ?1 WHERE name_hash = ?2",
            params![ts, old_hash],
        )?;
        Ok(())
    }

    pub fn delete_group(&self, name: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        if name != "默认分组" {
            let rows: Vec<(String, Vec<u8>)> = {
                let mut stmt = conn.prepare(
                    "SELECT id, payload_enc FROM hosts_enc WHERE deleted_at IS NULL",
                )?;
                let mapped = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
                mapped.collect::<std::result::Result<Vec<_>, _>>()?
            };
            for (id, blob) in rows {
                if let Ok(mut p) = self.decrypt_json::<HostPayload>(&blob, &id) {
                    if p.group_name == name {
                        p.group_name = "默认分组".to_string();
                        let enc = self.encrypt_json(&p, &id)?;
                        conn.execute(
                            "UPDATE hosts_enc SET payload_enc = ?1, updated_at = ?2 WHERE id = ?3",
                            params![enc, ts, id],
                        )?;
                    }
                }
            }
        }
        let hash = self.vault.blind_index("host_group", name);
        conn.execute(
            "UPDATE host_groups_enc SET deleted_at = ?1, updated_at = ?1 WHERE name_hash = ?2",
            params![ts, hash],
        )?;
        Ok(())
    }

    pub fn move_host_group(&self, host_id: &str, group_name: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        let blob: Vec<u8> = conn.query_row(
            "SELECT payload_enc FROM hosts_enc WHERE id = ?1",
            params![host_id],
            |r| r.get(0),
        )?;
        let mut p: HostPayload = self.decrypt_json(&blob, host_id)?;
        p.group_name = group_name.to_string();
        let enc = self.encrypt_json(&p, host_id)?;
        conn.execute(
            "UPDATE hosts_enc SET payload_enc = ?1, updated_at = ?2 WHERE id = ?3",
            params![enc, ts, host_id],
        )?;
        Ok(())
    }

    pub fn list_db_connections(&self) -> Result<Vec<DbConnectionConfig>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, payload_enc, updated_at FROM db_connections_enc WHERE deleted_at IS NULL",
        )?;
        let raw_rows: Vec<(String, Vec<u8>, i64)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut list = Vec::with_capacity(raw_rows.len());
        for (id, blob, updated_at) in raw_rows {
            let p: DbConnPayload = self.decrypt_json(&blob, &id)?;
            list.push(DbConnectionConfig {
                id,
                name: p.name,
                db_type: p.db_type,
                host: p.host,
                port: p.port,
                username: p.username,
                default_db: p.default_db,
                ssh_host_id: p.ssh_host_id,
                updated_at,
            });
        }
        list.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(list)
    }

    pub fn save_db_connection(&self, input: DbConnectionInput) -> Result<DbConnectionConfig> {
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let updated_at = now_ms();
        let default_db = input
            .default_db
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let ssh_host_id = input
            .ssh_host_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let conn = self.conn.lock().unwrap();
        let existing_password: Option<String> = conn
            .query_row(
                "SELECT payload_enc FROM db_connections_enc WHERE id = ?1",
                params![id],
                |r| r.get::<_, Vec<u8>>(0),
            )
            .ok()
            .and_then(|blob| self.decrypt_json::<DbConnPayload>(&blob, &id).ok())
            .and_then(|p| p.password);

        let password = match input.password {
            Some(s) if !s.is_empty() => Some(s),
            _ => existing_password,
        };

        let payload = DbConnPayload {
            name: input.name.clone(),
            db_type: input.db_type.clone(),
            host: input.host.clone(),
            port: input.port,
            username: input.username.clone(),
            password,
            default_db: default_db.clone(),
            ssh_host_id: ssh_host_id.clone(),
        };
        let enc = self.encrypt_json(&payload, &id)?;

        conn.execute(
            "INSERT INTO db_connections_enc (id, payload_enc, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, NULL)
             ON CONFLICT(id) DO UPDATE SET
                payload_enc = excluded.payload_enc,
                updated_at = excluded.updated_at,
                deleted_at = NULL",
            params![id, enc, updated_at],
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
        let (blob, updated_at): (Vec<u8>, i64) = conn.query_row(
            "SELECT payload_enc, updated_at FROM db_connections_enc WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let p: DbConnPayload = self.decrypt_json(&blob, id)?;
        let cfg = DbConnectionConfig {
            id: id.to_string(),
            name: p.name,
            db_type: p.db_type,
            host: p.host,
            port: p.port,
            username: p.username,
            default_db: p.default_db,
            ssh_host_id: p.ssh_host_id,
            updated_at,
        };
        Ok((cfg, p.password))
    }

    pub fn delete_db_connection(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now_ms();
        conn.execute(
            "UPDATE db_connections_enc SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
            params![ts, id],
        )?;
        Ok(())
    }

    /// 读取加密的应用元数据（如授权证书、远程策略缓存、单调时钟高水位）
    pub fn get_meta(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        let blob: Option<Vec<u8>> = conn
            .query_row(
                "SELECT payload_enc FROM app_meta_enc WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .ok();
        match blob {
            Some(b) => {
                let aad = format!("app_meta:{key}");
                let bytes = self.vault.decrypt_with_aad(&b, aad.as_bytes())?;
                Ok(Some(String::from_utf8(bytes)?))
            }
            None => Ok(None),
        }
    }

    /// 写入加密的应用元数据（AES-256-GCM + AAD，防本地直接篡改）
    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let aad = format!("app_meta:{key}");
        let enc = self.vault.encrypt_with_aad(value.as_bytes(), aad.as_bytes())?;
        let ts = now_ms();
        conn.execute(
            "INSERT INTO app_meta_enc (key, payload_enc, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
                payload_enc = excluded.payload_enc,
                updated_at = excluded.updated_at",
            params![key, enc, ts],
        )?;
        Ok(())
    }

    pub fn delete_meta(&self, key: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM app_meta_enc WHERE key = ?1", params![key])?;
        Ok(())
    }
}

fn has_legacy_plaintext_tables(path: &Path) -> Result<bool> {
    let conn = Connection::open(path)?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('hosts', 'host_groups', 'db_connections', 'known_hosts')",
        [],
        |r| r.get(0),
    )?;
    Ok(count > 0)
}

/// 将旧版明文表中的所有数据读出，加密写入全新的临时 SQLite 文件后原子替换，确保磁盘不留任何历史明文页
fn migrate_plaintext_db_atomically(path: &Path, vault: &Vault) -> Result<()> {
    let legacy_vault = Vault::from_passphrase("rustshell-local-mvp-key", b"rustshell-salt-v1").ok();
    let decrypt_legacy_secret = |blob: Option<Vec<u8>>| -> Option<String> {
        let b = blob?;
        vault
            .decrypt(&b)
            .ok()
            .or_else(|| legacy_vault.as_ref().and_then(|lv| lv.decrypt(&b).ok()))
    };

    let tmp_path = path.with_extension("db.migrating");
    let _ = std::fs::remove_file(&tmp_path);

    {
        let old = Connection::open(path)?;
        let new_conn = Connection::open(&tmp_path)?;
        new_conn.execute_batch(ENCRYPTED_SCHEMA)?;

        // 1. hosts -> hosts_enc
        if table_exists(&old, "hosts") {
            let mut stmt = old.prepare(
                "SELECT id, group_name, name, host, port, username, auth_type, secret_enc, key_path, transport, updated_at, deleted_at FROM hosts",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let payload = HostPayload {
                    group_name: row.get(1)?,
                    name: row.get(2)?,
                    host: row.get(3)?,
                    port: row.get::<_, i64>(4)? as u16,
                    username: row.get(5)?,
                    auth_type: AuthType::from_str(&row.get::<_, String>(6)?),
                    secret: decrypt_legacy_secret(row.get(7)?),
                    key_path: row.get(8)?,
                    transport: TransportMode::from_str(&row.get::<_, String>(9)?),
                };
                let updated_at: i64 = row.get(10)?;
                let deleted_at: Option<i64> = row.get(11)?;
                let enc = vault.encrypt_with_aad(&serde_json::to_vec(&payload)?, id.as_bytes())?;
                new_conn.execute(
                    "INSERT OR REPLACE INTO hosts_enc (id, payload_enc, updated_at, deleted_at) VALUES (?1, ?2, ?3, ?4)",
                    params![id, enc, updated_at, deleted_at],
                )?;
            }
        }

        // 2. host_groups -> host_groups_enc
        if table_exists(&old, "host_groups") {
            let mut stmt = old.prepare(
                "SELECT id, name, updated_at, deleted_at FROM host_groups",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let name: String = row.get(1)?;
                let updated_at: i64 = row.get(2)?;
                let deleted_at: Option<i64> = row.get(3)?;
                let name_hash = vault.blind_index("host_group", &name);
                let enc = vault.encrypt_with_aad(
                    &serde_json::to_vec(&GroupPayload { name })?,
                    id.as_bytes(),
                )?;
                new_conn.execute(
                    "INSERT OR REPLACE INTO host_groups_enc (id, name_hash, payload_enc, updated_at, deleted_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, name_hash, enc, updated_at, deleted_at],
                )?;
            }
        }

        // 3. db_connections -> db_connections_enc
        if table_exists(&old, "db_connections") {
            let mut stmt = old.prepare(
                "SELECT id, name, db_type, host, port, username, password_enc, default_db, ssh_host_id, updated_at, deleted_at FROM db_connections",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let payload = DbConnPayload {
                    name: row.get(1)?,
                    db_type: DbType::from_str(&row.get::<_, String>(2)?),
                    host: row.get(3)?,
                    port: row.get::<_, i64>(4)? as u16,
                    username: row.get(5)?,
                    password: decrypt_legacy_secret(row.get(6)?),
                    default_db: row.get(7)?,
                    ssh_host_id: row.get(8)?,
                };
                let updated_at: i64 = row.get(9)?;
                let deleted_at: Option<i64> = row.get(10)?;
                let enc = vault.encrypt_with_aad(&serde_json::to_vec(&payload)?, id.as_bytes())?;
                new_conn.execute(
                    "INSERT OR REPLACE INTO db_connections_enc (id, payload_enc, updated_at, deleted_at) VALUES (?1, ?2, ?3, ?4)",
                    params![id, enc, updated_at, deleted_at],
                )?;
            }
        }

        // 4. known_hosts -> known_hosts_enc
        if table_exists(&old, "known_hosts") {
            let mut stmt =
                old.prepare("SELECT host_port, fingerprint, updated_at FROM known_hosts")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let host_port: String = row.get(0)?;
                let fingerprint: String = row.get(1)?;
                let updated_at: i64 = row.get(2)?;
                let (host, port) = match host_port.rsplit_once(':') {
                    Some((h, p)) => (h.to_string(), p.parse::<u16>().unwrap_or(22)),
                    None => (host_port.clone(), 22),
                };
                let host_hash = vault.blind_index("known_host", &host_port);
                let payload = KnownHostPayload {
                    host,
                    port,
                    fingerprint,
                };
                let enc = vault
                    .encrypt_with_aad(&serde_json::to_vec(&payload)?, host_hash.as_bytes())?;
                new_conn.execute(
                    "INSERT OR REPLACE INTO known_hosts_enc (host_hash, payload_enc, updated_at) VALUES (?1, ?2, ?3)",
                    params![host_hash, enc, updated_at],
                )?;
            }
        }
    }

    // 清除旧明文库及 WAL / SHM 文件，然后原子替换
    let wal = Path::new(&format!("{}-wal", path.display())).to_path_buf();
    let shm = Path::new(&format!("{}-shm", path.display())).to_path_buf();
    secure_remove_file(&wal);
    secure_remove_file(&shm);
    secure_remove_file(path);
    std::fs::rename(&tmp_path, path)?;
    Ok(())
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![name],
        |r| r.get::<_, i64>(0),
    )
    .map(|c| c > 0)
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_full_row_encryption_hides_all_plaintext_on_disk() {
        let dir = std::env::temp_dir().join(format!("rustshell-db-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("rustshell.db");

        let vault = Vault::from_raw_key(&[7u8; 32]).unwrap();
        let db = Database::open(&db_path, vault).unwrap();

        db.create_group("生产核心集群").unwrap();
        let host = db
            .save_host(HostInput {
                id: None,
                group_name: "生产核心集群".into(),
                name: "prod-gateway-01".into(),
                host: "10.88.99.123".into(),
                port: 2222,
                username: "superops".into(),
                auth_type: AuthType::Password,
                secret: Some("TopSecretSSH!".into()),
                key_path: None,
                transport: Some(TransportMode::Direct),
            })
            .unwrap();
        db.verify_or_trust_host_key("10.88.99.123", 2222, "SHA256:abcdef1234567890")
            .unwrap();
        db.save_db_connection(DbConnectionInput {
            id: None,
            name: "billing-pg".into(),
            db_type: DbType::Postgres,
            host: "10.88.99.200".into(),
            port: 5432,
            username: "pgadmin".into(),
            password: Some("PgSecret999!".into()),
            default_db: Some("billing".into()),
            ssh_host_id: Some(host.id.clone()),
        })
        .unwrap();

        // 验证正常解密读回
        let (loaded, sec) = db.get_host_with_secret(&host.id).unwrap();
        assert_eq!(loaded.host, "10.88.99.123");
        assert_eq!(sec.as_deref(), Some("TopSecretSSH!"));
        // 指纹变更必须被拦截
        assert!(db
            .verify_or_trust_host_key("10.88.99.123", 2222, "SHA256:tampered")
            .is_err());

        drop(db);

        // 读取磁盘上整个 db + wal 原始字节，确认绝不含任何明文敏感信息
        let mut raw_bytes = std::fs::read(&db_path).unwrap();
        if let Ok(wal) = std::fs::read(dir.join("rustshell.db-wal")) {
            raw_bytes.extend_from_slice(&wal);
        }
        let raw_lossy = String::from_utf8_lossy(&raw_bytes);
        for sensitive in [
            "生产核心集群",
            "prod-gateway-01",
            "10.88.99.123",
            "superops",
            "TopSecretSSH!",
            "SHA256:abcdef1234567890",
            "billing-pg",
            "10.88.99.200",
            "pgadmin",
            "PgSecret999!",
        ] {
            assert!(
                !raw_lossy.contains(sensitive),
                "leaked plaintext in db file: {sensitive}"
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
