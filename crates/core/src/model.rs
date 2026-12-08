use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuthType {
    Password,
    Key,
}

impl AuthType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::Key => "key",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "key" => Self::Key,
            _ => Self::Password,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TransportMode {
    Direct,
    Proxy,
    QuicAccel,
    KcpFecAccel,
}

impl TransportMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Proxy => "proxy",
            Self::QuicAccel => "quic_accel",
            Self::KcpFecAccel => "kcp_fec_accel",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "proxy" => Self::Proxy,
            "quic_accel" => Self::QuicAccel,
            "kcp_fec_accel" => Self::KcpFecAccel,
            _ => Self::Direct,
        }
    }
}

/// 主机连接配置（预留 updated_at / deleted_at 字段以便未来多设备同步）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostConfig {
    pub id: String,
    pub group_name: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub key_path: Option<String>,
    pub transport: TransportMode,
    pub updated_at: i64,
}

/// 前端新建或更新主机时的入参（明文 secret 仅在入库前加密）
#[derive(Debug, Clone, Deserialize)]
pub struct HostInput {
    pub id: Option<String>,
    pub group_name: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: AuthType,
    pub secret: Option<String>,
    pub key_path: Option<String>,
    pub transport: Option<TransportMode>,
}

/// 预留：命令与路径历史记录（未来挂 FTS5 全文搜索与多设备同步）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandHistoryEntry {
    pub id: String,
    pub host_id: Option<String>,
    pub command: String,
    pub cwd: Option<String>,
    pub used_count: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DbType {
    Mysql,
    Postgres,
    Redis,
}

impl DbType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Mysql => "mysql",
            Self::Postgres => "postgres",
            Self::Redis => "redis",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "postgres" => Self::Postgres,
            "redis" => Self::Redis,
            _ => Self::Mysql,
        }
    }
}

/// 数据库连接配置（支持绑定已有 SSH 主机自动走内网隧道）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbConnectionConfig {
    pub id: String,
    pub name: String,
    pub db_type: DbType,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub default_db: Option<String>,
    pub ssh_host_id: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DbConnectionInput {
    pub id: Option<String>,
    pub name: String,
    pub db_type: DbType,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: Option<String>,
    pub default_db: Option<String>,
    pub ssh_host_id: Option<String>,
}
