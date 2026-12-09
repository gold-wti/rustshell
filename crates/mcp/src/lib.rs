use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Result};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use dashmap::DashMap;
use finalshell_core::{
    crypto::{secure_remove_file, write_secret_file, Vault},
    Database, DbConnectionConfig, HostConfig,
};
use finalshell_db::DbManager;
use finalshell_ssh::{sftp::shell_quote, SessionManager};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex, RwLock};
use uuid::Uuid;

const MAX_AUDIT_LOGS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct McpPermissions {
    /// 查看主机列表、实时监控与系统信息
    pub read_hosts_monitor: bool,
    /// 执行远程 Shell 命令（高危黑名单保护）
    pub ssh_exec: bool,
    /// 浏览远程目录与读取文本文件
    pub sftp_read: bool,
    /// 写入/修改远程文本文件
    pub sftp_write: bool,
    /// 查看 Docker / Systemd / Crontab 列表与最近日志
    pub ops_read: bool,
    /// 启停/重启 Docker 容器与 Systemd 服务
    pub ops_write: bool,
    /// 查看数据库/表结构与只读 SQL（SELECT/SHOW/DESC/EXPLAIN）
    pub db_read: bool,
    /// 执行写入类 SQL（INSERT/UPDATE/DELETE/DDL）
    pub db_write: bool,
}

impl McpPermissions {
    pub fn readonly() -> Self {
        Self {
            read_hosts_monitor: true,
            ssh_exec: false,
            sftp_read: true,
            sftp_write: false,
            ops_read: true,
            ops_write: false,
            db_read: true,
            db_write: false,
        }
    }

    pub fn full() -> Self {
        Self {
            read_hosts_monitor: true,
            ssh_exec: true,
            sftp_read: true,
            sftp_write: true,
            ops_read: true,
            ops_write: true,
            db_read: true,
            db_write: true,
        }
    }
}

impl Default for McpPermissions {
    fn default() -> Self {
        Self::readonly()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpConfig {
    pub enabled: bool,
    pub port: u16,
    pub token: String,
    pub permissions: McpPermissions,
}

impl Default for McpConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            port: 17920,
            token: format!("rs_{}", Uuid::new_v4().simple()),
            permissions: McpPermissions::readonly(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct McpAuditEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub tool: String,
    pub target: String,
    pub status: String, // "ok" | "denied" | "error"
    pub detail: String,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpStateSnapshot {
    pub running: bool,
    pub bound_port: Option<u16>,
    pub endpoint: String,
    pub config: McpConfig,
    pub audit_logs: Vec<McpAuditEntry>,
}

struct McpRuntime {
    db: Arc<Database>,
    sessions: Arc<SessionManager>,
    db_manager: Arc<DbManager>,
    config: Arc<RwLock<McpConfig>>,
    audit_logs: Arc<RwLock<VecDeque<McpAuditEntry>>>,
    /// db_conn_id -> db_session_id
    db_cache: DashMap<String, String>,
}

pub struct McpController {
    config_path: PathBuf,
    runtime: Arc<McpRuntime>,
    running_port: Arc<RwLock<Option<u16>>>,
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
}

impl McpController {
    pub fn new(
        config_path: PathBuf,
        db: Arc<Database>,
        sessions: Arc<SessionManager>,
        db_manager: Arc<DbManager>,
    ) -> Self {
        let cfg = load_config(&config_path, db.vault()).unwrap_or_default();
        let _ = save_config(&config_path, db.vault(), &cfg);
        Self {
            config_path,
            runtime: Arc::new(McpRuntime {
                db,
                sessions,
                db_manager,
                config: Arc::new(RwLock::new(cfg)),
                audit_logs: Arc::new(RwLock::new(VecDeque::with_capacity(MAX_AUDIT_LOGS))),
                db_cache: DashMap::new(),
            }),
            running_port: Arc::new(RwLock::new(None)),
            shutdown_tx: Mutex::new(None),
        }
    }

    pub async fn auto_start_if_enabled(&self) {
        let enabled = self.runtime.config.read().await.enabled;
        if enabled {
            let _ = self.start().await;
        }
    }

    pub async fn snapshot(&self) -> McpStateSnapshot {
        let cfg = self.runtime.config.read().await.clone();
        let bound_port = *self.running_port.read().await;
        let port = bound_port.unwrap_or(cfg.port);
        let logs: Vec<McpAuditEntry> = self.runtime.audit_logs.read().await.iter().cloned().collect();
        McpStateSnapshot {
            running: bound_port.is_some(),
            bound_port,
            endpoint: format!("http://127.0.0.1:{port}/mcp"),
            config: cfg,
            audit_logs: logs,
        }
    }

    pub async fn update_config(&self, mut next: McpConfig) -> Result<McpStateSnapshot> {
        if next.port < 1024 {
            return Err(anyhow!("端口范围请设置在 1024 ~ 65535 之间"));
        }
        if next.token.trim().is_empty() {
            next.token = format!("rs_{}", Uuid::new_v4().simple());
        }
        let prev_port = self.runtime.config.read().await.port;
        let was_running = self.running_port.read().await.is_some();

        *self.runtime.config.write().await = next.clone();
        save_config(&self.config_path, self.runtime.db.vault(), &next)?;

        if next.enabled && !was_running {
            self.start().await?;
        } else if !next.enabled && was_running {
            self.stop().await;
        } else if next.enabled && was_running && prev_port != next.port {
            self.stop().await;
            self.start().await?;
        }

        Ok(self.snapshot().await)
    }

    pub async fn start(&self) -> Result<McpStateSnapshot> {
        if self.running_port.read().await.is_some() {
            return Ok(self.snapshot().await);
        }
        let port = self.runtime.config.read().await.port;
        let listener = TcpListener::bind(("127.0.0.1", port))
            .await
            .map_err(|e| anyhow!("无法监听 127.0.0.1:{port}: {e}"))?;

        let (tx, rx) = oneshot::channel::<()>();
        *self.shutdown_tx.lock().await = Some(tx);
        *self.running_port.write().await = Some(port);

        {
            let mut cfg = self.runtime.config.write().await;
            cfg.enabled = true;
            let _ = save_config(&self.config_path, self.runtime.db.vault(), &cfg);
        }

        let app = Router::new()
            .route("/mcp", post(handle_mcp_post))
            .route("/health", get(|| async { "ok" }))
            .with_state(Arc::clone(&self.runtime));

        let running_port = Arc::clone(&self.running_port);
        tokio::spawn(async move {
            let server = axum::serve(listener, app).with_graceful_shutdown(async move {
                let _ = rx.await;
            });
            let _ = server.await;
            *running_port.write().await = None;
        });

        Ok(self.snapshot().await)
    }

    pub async fn stop(&self) -> McpStateSnapshot {
        if let Some(tx) = self.shutdown_tx.lock().await.take() {
            let _ = tx.send(());
        }
        *self.running_port.write().await = None;
        {
            let mut cfg = self.runtime.config.write().await;
            cfg.enabled = false;
            let _ = save_config(&self.config_path, self.runtime.db.vault(), &cfg);
        }
        self.snapshot().await
    }

    pub async fn clear_logs(&self) {
        self.runtime.audit_logs.write().await.clear();
    }
}

const MCP_CONFIG_AAD: &[u8] = b"rustshell-mcp-config-v1";

fn load_config(enc_path: &PathBuf, vault: &Vault) -> Result<McpConfig> {
    if enc_path.exists() {
        let blob = std::fs::read(enc_path)?;
        let plain = vault.decrypt_with_aad(&blob, MCP_CONFIG_AAD)?;
        return Ok(serde_json::from_slice(&plain)?);
    }
    // 兼容迁移旧版明文 mcp_config.json -> mcp_config.enc 并安全擦除明文文件
    let legacy_path = enc_path.with_extension("json");
    if legacy_path.exists() {
        let text = std::fs::read_to_string(&legacy_path)?;
        let cfg: McpConfig = serde_json::from_str(&text)?;
        let _ = save_config(enc_path, vault, &cfg);
        secure_remove_file(&legacy_path);
        return Ok(cfg);
    }
    Err(anyhow!("mcp config not found"))
}

fn save_config(enc_path: &PathBuf, vault: &Vault, cfg: &McpConfig) -> Result<()> {
    let bytes = serde_json::to_vec(cfg)?;
    let enc = vault.encrypt_with_aad(&bytes, MCP_CONFIG_AAD)?;
    write_secret_file(enc_path, &enc)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Deserialize)]
struct JsonRpcReq {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

async fn handle_mcp_post(
    State(rt): State<Arc<McpRuntime>>,
    headers: HeaderMap,
    Json(req): Json<JsonRpcReq>,
) -> impl IntoResponse {
    // Bearer Token 校验
    let expected_token = rt.config.read().await.token.clone();
    if !expected_token.is_empty() {
        let auth = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let expected = format!("Bearer {expected_token}");
        if auth != expected {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({
                    "jsonrpc": "2.0",
                    "id": req.id,
                    "error": { "code": -32001, "message": "Unauthorized: invalid Bearer token" }
                })),
            );
        }
    }

    // 通知类消息无需响应体
    if req.id.is_none() || req.method.starts_with("notifications/") {
        return (StatusCode::ACCEPTED, Json(json!({})));
    }
    let id = req.id.unwrap_or(Value::Null);

    let result = match req.method.as_str() {
        "initialize" => Ok(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": {
                "tools": { "listChanged": true }
            },
            "serverInfo": {
                "name": "rustshell-mcp",
                "version": "0.1.0"
            },
            "instructions": "RustShell MCP Server 提供对用户已配置 SSH 服务器（监控、命令执行、SFTP 文件、Docker、Systemd、Crontab）及 MySQL/PostgreSQL 数据库（自动走 SSH 隧道）的安全访问。\n使用指引：\n1. 首次操作服务器前，先调用 list_hosts 获取准确的主机名称（host）或 ID，不要凭空猜测。\n2. 首次操作数据库前，先调用 list_db_connections 获取连接名（connection），再依次调用 db_list_databases / db_list_tables / db_table_schema / db_query。\n3. 工具权限由用户在 RustShell 桌面端实时勾选控制；若某项工具不在列表或返回权限不足，请告知用户在桌面端 MCP 窗口开启对应权限。\n4. 优先使用专用只读工具（server_metrics、docker_logs、systemd_logs、sftp_read_file）排查问题，尽量避免不必要的写操作。"
        })),
        "ping" => Ok(json!({})),
        "tools/list" => {
            let perms = rt.config.read().await.permissions.clone();
            Ok(json!({ "tools": build_tool_list(&perms) }))
        }
        "tools/call" => {
            let name = req
                .params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            handle_tool_call(&rt, &name, args).await
        }
        other => Err((-32601, format!("Method not found: {other}"))),
    };

    match result {
        Ok(res) => (
            StatusCode::OK,
            Json(json!({ "jsonrpc": "2.0", "id": id, "result": res })),
        ),
        Err((code, message)) => (
            StatusCode::OK,
            Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })),
        ),
    }
}

fn build_tool_list(p: &McpPermissions) -> Vec<Value> {
    let mut tools = Vec::new();
    let host_prop = json!({
        "type": "string",
        "description": "主机名称、ID 或 IP 地址（对应 RustShell 中已配置的主机）"
    });

    if p.read_hosts_monitor {
        tools.push(json!({
            "name": "list_hosts",
            "description": "列出 RustShell 中已配置的 SSH 主机（仅基本信息，不含密码和私钥）",
            "inputSchema": { "type": "object", "properties": {} }
        }));
        tools.push(json!({
            "name": "server_metrics",
            "description": "采集目标服务器的 CPU、内存、交换、磁盘、多网卡速率、Top 进程、负载和 RTT",
            "inputSchema": { "type": "object", "properties": { "host": host_prop }, "required": ["host"] }
        }));
        tools.push(json!({
            "name": "server_system_info",
            "description": "获取目标服务器的操作系统、内核、CPU 型号核数、总内存等详情",
            "inputSchema": { "type": "object", "properties": { "host": host_prop }, "required": ["host"] }
        }));
    }

    if p.ssh_exec {
        tools.push(json!({
            "name": "ssh_exec",
            "description": "在目标 SSH 主机上执行 Shell 命令并返回 stdout/stderr/exit_code（带超时与安全黑名单拦截）",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": host_prop,
                    "command": { "type": "string", "description": "要执行的 Shell 命令" },
                    "timeout_secs": { "type": "integer", "description": "超时秒数，默认 30，最大 120" }
                },
                "required": ["host", "command"]
            }
        }));
    }

    if p.sftp_read {
        tools.push(json!({
            "name": "sftp_list_dir",
            "description": "通过 SFTP 列出远程目录文件与权限",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": host_prop,
                    "path": { "type": "string", "description": "远程目录路径，默认家目录 '.'" }
                },
                "required": ["host"]
            }
        }));
        tools.push(json!({
            "name": "sftp_read_file",
            "description": "通过 SFTP 读取远程文本文件内容（限制 2MB）",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": host_prop,
                    "path": { "type": "string", "description": "远程文件完整路径" }
                },
                "required": ["host", "path"]
            }
        }));
    }

    if p.sftp_write {
        tools.push(json!({
            "name": "sftp_write_file",
            "description": "通过 SFTP 写入或更新远程文本文件",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": host_prop,
                    "path": { "type": "string", "description": "远程文件完整路径" },
                    "content": { "type": "string", "description": "要写入的完整文本内容" }
                },
                "required": ["host", "path", "content"]
            }
        }));
    }

    if p.ops_read {
        tools.push(json!({
            "name": "docker_list",
            "description": "列出目标主机上的 Docker 容器列表与状态",
            "inputSchema": { "type": "object", "properties": { "host": host_prop }, "required": ["host"] }
        }));
        tools.push(json!({
            "name": "docker_logs",
            "description": "获取指定 Docker 容器的最近 N 行日志",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": host_prop,
                    "container": { "type": "string", "description": "容器 ID 或名称" },
                    "tail": { "type": "integer", "description": "拉取末尾行数，默认 100" }
                },
                "required": ["host", "container"]
            }
        }));
        tools.push(json!({
            "name": "systemd_list",
            "description": "列出目标主机上的 Systemd 服务列表",
            "inputSchema": { "type": "object", "properties": { "host": host_prop }, "required": ["host"] }
        }));
        tools.push(json!({
            "name": "systemd_logs",
            "description": "获取指定 Systemd 服务的最近 N 行 journalctl 日志",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": host_prop,
                    "unit": { "type": "string", "description": "服务名，如 nginx.service" },
                    "lines": { "type": "integer", "description": "行数，默认 100" }
                },
                "required": ["host", "unit"]
            }
        }));
        tools.push(json!({
            "name": "cron_list",
            "description": "查看目标主机的 Crontab 定时任务列表",
            "inputSchema": { "type": "object", "properties": { "host": host_prop }, "required": ["host"] }
        }));
    }

    if p.ops_write {
        tools.push(json!({
            "name": "docker_action",
            "description": "对指定 Docker 容器执行 start / stop / restart",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": host_prop,
                    "container": { "type": "string" },
                    "action": { "type": "string", "enum": ["start", "stop", "restart"] }
                },
                "required": ["host", "container", "action"]
            }
        }));
        tools.push(json!({
            "name": "systemd_action",
            "description": "对指定 Systemd 服务执行 start / stop / restart / reload",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": host_prop,
                    "unit": { "type": "string" },
                    "action": { "type": "string", "enum": ["start", "stop", "restart", "reload"] }
                },
                "required": ["host", "unit", "action"]
            }
        }));
    }

    if p.db_read {
        let db_prop = json!({
            "type": "string",
            "description": "数据库连接名称或 ID（对应 RustShell 中已配置的数据库）"
        });
        tools.push(json!({
            "name": "list_db_connections",
            "description": "列出 RustShell 中已配置的数据库连接（不含密码）",
            "inputSchema": { "type": "object", "properties": {} }
        }));
        tools.push(json!({
            "name": "db_list_databases",
            "description": "列出目标数据库实例中的所有数据库",
            "inputSchema": { "type": "object", "properties": { "connection": db_prop }, "required": ["connection"] }
        }));
        tools.push(json!({
            "name": "db_list_tables",
            "description": "列出指定数据库中的所有表",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connection": db_prop,
                    "database": { "type": "string" }
                },
                "required": ["connection", "database"]
            }
        }));
        tools.push(json!({
            "name": "db_table_schema",
            "description": "查看指定数据表的字段结构与主键",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connection": db_prop,
                    "database": { "type": "string" },
                    "table": { "type": "string" }
                },
                "required": ["connection", "database", "table"]
            }
        }));
        tools.push(json!({
            "name": "db_query",
            "description": if p.db_write {
                "执行 SQL 语句（支持查询与写入）"
            } else {
                "执行只读 SQL 查询（仅允许 SELECT / SHOW / DESCRIBE / EXPLAIN）"
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connection": db_prop,
                    "database": { "type": "string", "description": "可选，目标数据库名" },
                    "sql": { "type": "string", "description": "SQL 语句" }
                },
                "required": ["connection", "sql"]
            }
        }));
    }

    tools
}

async fn push_audit(
    rt: &McpRuntime,
    tool: &str,
    target: &str,
    status: &str,
    detail: String,
    elapsed_ms: u64,
) {
    let mut logs = rt.audit_logs.write().await;
    if logs.len() >= MAX_AUDIT_LOGS {
        logs.pop_back();
    }
    logs.push_front(McpAuditEntry {
        id: Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        tool: tool.to_string(),
        target: target.to_string(),
        status: status.to_string(),
        detail,
        elapsed_ms,
    });
}

fn is_dangerous_command(cmd: &str) -> bool {
    let lower = cmd.to_lowercase();
    let blocked = [
        "rm -rf /",
        "rm -fr /",
        "rm -rf /*",
        "mkfs.",
        "dd if=",
        ":(){ :|:& };:",
        "shutdown",
        "reboot",
        "poweroff",
        "init 0",
    ];
    blocked.iter().any(|p| lower.contains(p))
}

fn is_readonly_sql(sql: &str) -> bool {
    let upper = sql
        .trim_start_matches(|c: char| c.is_whitespace() || c == '(')
        .to_ascii_uppercase();
    ["SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "WITH"]
        .iter()
        .any(|kw| upper.starts_with(kw))
}

async fn resolve_host_session(rt: &McpRuntime, query: &str) -> Result<(HostConfig, String)> {
    let hosts = rt.db.list_hosts()?;
    let matched = hosts
        .into_iter()
        .find(|h| h.id == query || h.name == query || h.host == query)
        .ok_or_else(|| anyhow!("未找到匹配的主机配置: {query}"))?;
    let (cfg, secret) = rt.db.get_host_with_secret(&matched.id)?;
    let sid = rt.sessions.ensure_host_session(&cfg, secret).await?;
    Ok((cfg, sid))
}

async fn resolve_db_session(rt: &McpRuntime, query: &str) -> Result<(DbConnectionConfig, String)> {
    let conns = rt.db.list_db_connections()?;
    let matched = conns
        .into_iter()
        .find(|c| c.id == query || c.name == query)
        .ok_or_else(|| anyhow!("未找到匹配的数据库连接: {query}"))?;

    if let Some(existing_sid) = rt.db_cache.get(&matched.id).map(|e| e.value().clone()) {
        return Ok((matched, existing_sid));
    }

    let (cfg, password) = rt.db.get_db_connection_with_secret(&matched.id)?;
    let tunnel = if let Some(ssh_host_id) = cfg.ssh_host_id.as_deref() {
        let (ssh_host, ssh_secret) = rt.db.get_host_with_secret(ssh_host_id)?;
        Some(
            rt.sessions
                .open_local_tunnel(&ssh_host, ssh_secret, &cfg.host, cfg.port)
                .await?,
        )
    } else {
        None
    };

    let sid = rt.db_manager.connect(&cfg, password, tunnel).await?;
    rt.db_cache.insert(cfg.id.clone(), sid.clone());
    Ok((cfg, sid))
}

async fn handle_tool_call(
    rt: &McpRuntime,
    name: &str,
    args: Value,
) -> std::result::Result<Value, (i32, String)> {
    let start = Instant::now();
    let perms = rt.config.read().await.permissions.clone();
    let target = args
        .get("host")
        .or_else(|| args.get("connection"))
        .and_then(|v| v.as_str())
        .unwrap_or("-")
        .to_string();

    // 1. 严格权限检查
    let allowed = match name {
        "list_hosts" | "server_metrics" | "server_system_info" => perms.read_hosts_monitor,
        "ssh_exec" => perms.ssh_exec,
        "sftp_list_dir" | "sftp_read_file" => perms.sftp_read,
        "sftp_write_file" => perms.sftp_write,
        "docker_list" | "docker_logs" | "systemd_list" | "systemd_logs" | "cron_list" => {
            perms.ops_read
        }
        "docker_action" | "systemd_action" => perms.ops_write,
        "list_db_connections" | "db_list_databases" | "db_list_tables" | "db_table_schema" => {
            perms.db_read
        }
        "db_query" => {
            let sql = args.get("sql").and_then(|v| v.as_str()).unwrap_or("");
            if is_readonly_sql(sql) {
                perms.db_read
            } else {
                perms.db_write
            }
        }
        _ => {
            return Err((-32602, format!("Unknown tool: {name}")));
        }
    };

    if !allowed {
        let msg = format!("权限不足：桌面端 MCP Server 未开启 `{name}` 所需权限");
        push_audit(
            rt,
            name,
            &target,
            "denied",
            msg.clone(),
            start.elapsed().as_millis() as u64,
        )
        .await;
        return Ok(json!({
            "content": [{ "type": "text", "text": msg }],
            "isError": true
        }));
    }

    // 2. 执行工具
    let exec_res = dispatch_tool(rt, name, &args).await;
    let elapsed = start.elapsed().as_millis() as u64;

    match exec_res {
        Ok(data) => {
            let text = serde_json::to_string_pretty(&data).unwrap_or_else(|_| data.to_string());
            push_audit(rt, name, &target, "ok", "执行成功".to_string(), elapsed).await;
            Ok(json!({
                "content": [{ "type": "text", "text": text }],
                "isError": false
            }))
        }
        Err(e) => {
            let msg = e.to_string();
            push_audit(rt, name, &target, "error", msg.clone(), elapsed).await;
            Ok(json!({
                "content": [{ "type": "text", "text": format!("执行失败: {msg}") }],
                "isError": true
            }))
        }
    }
}

async fn dispatch_tool(rt: &McpRuntime, name: &str, args: &Value) -> Result<Value> {
    let req_str = |k: &str| -> Result<String> {
        args.get(k)
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| anyhow!("缺少必填参数: {k}"))
    };

    match name {
        "list_hosts" => Ok(serde_json::to_value(rt.db.list_hosts()?)?),
        "server_metrics" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            Ok(serde_json::to_value(rt.sessions.sample_metrics(&sid).await?)?)
        }
        "server_system_info" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            Ok(serde_json::to_value(rt.sessions.system_info(&sid).await?)?)
        }
        "ssh_exec" => {
            let cmd = req_str("command")?;
            if is_dangerous_command(&cmd) {
                return Err(anyhow!("高危命令已被安全策略拦截: {cmd}"));
            }
            let timeout = args
                .get("timeout_secs")
                .and_then(|v| v.as_u64())
                .unwrap_or(30);
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            let (stdout, stderr, exit_code, truncated) = rt
                .sessions
                .exec_with_timeout(&sid, &cmd, timeout, 64 * 1024)
                .await?;
            Ok(json!({
                "stdout": stdout,
                "stderr": stderr,
                "exit_code": exit_code,
                "truncated": truncated
            }))
        }
        "sftp_list_dir" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or(".");
            Ok(serde_json::to_value(
                rt.sessions.sftp_list_dir(&sid, path).await?,
            )?)
        }
        "sftp_read_file" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            let path = req_str("path")?;
            let content = rt.sessions.sftp_read_text(&sid, &path).await?;
            Ok(json!({ "path": path, "content": content }))
        }
        "sftp_write_file" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            let path = req_str("path")?;
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("缺少必填参数: content"))?;
            rt.sessions.sftp_write_text(&sid, &path, content).await?;
            Ok(json!({ "ok": true, "path": path }))
        }
        "docker_list" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            Ok(serde_json::to_value(rt.sessions.ops_docker_list(&sid).await?)?)
        }
        "docker_logs" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            let container = req_str("container")?;
            let tail = args
                .get("tail")
                .and_then(|v| v.as_u64())
                .unwrap_or(100)
                .clamp(1, 2000);
            let cmd = format!("docker logs --tail {tail} {} 2>&1", shell_quote(&container));
            let (stdout, _, _, truncated) = rt
                .sessions
                .exec_with_timeout(&sid, &cmd, 20, 64 * 1024)
                .await?;
            Ok(json!({ "container": container, "logs": stdout, "truncated": truncated }))
        }
        "docker_action" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            let container = req_str("container")?;
            let action = req_str("action")?;
            rt.sessions
                .ops_docker_action(&sid, &container, &action)
                .await?;
            Ok(json!({ "ok": true, "container": container, "action": action }))
        }
        "systemd_list" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            Ok(serde_json::to_value(
                rt.sessions.ops_systemd_list(&sid).await?,
            )?)
        }
        "systemd_logs" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            let unit = req_str("unit")?;
            let lines = args
                .get("lines")
                .and_then(|v| v.as_u64())
                .unwrap_or(100)
                .clamp(1, 2000);
            let cmd = format!(
                "journalctl -u {} -n {lines} --no-pager 2>&1",
                shell_quote(&unit)
            );
            let (stdout, _, _, truncated) = rt
                .sessions
                .exec_with_timeout(&sid, &cmd, 20, 64 * 1024)
                .await?;
            Ok(json!({ "unit": unit, "logs": stdout, "truncated": truncated }))
        }
        "systemd_action" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            let unit = req_str("unit")?;
            let action = req_str("action")?;
            rt.sessions
                .ops_systemd_action(&sid, &unit, &action)
                .await?;
            Ok(json!({ "ok": true, "unit": unit, "action": action }))
        }
        "cron_list" => {
            let (_, sid) = resolve_host_session(rt, &req_str("host")?).await?;
            Ok(serde_json::to_value(rt.sessions.ops_cron_list(&sid).await?)?)
        }
        "list_db_connections" => Ok(serde_json::to_value(rt.db.list_db_connections()?)?),
        "db_list_databases" => {
            let (_, sid) = resolve_db_session(rt, &req_str("connection")?).await?;
            Ok(serde_json::to_value(
                rt.db_manager.list_databases(&sid).await?,
            )?)
        }
        "db_list_tables" => {
            let (_, sid) = resolve_db_session(rt, &req_str("connection")?).await?;
            let database = req_str("database")?;
            Ok(serde_json::to_value(
                rt.db_manager.list_tables(&sid, &database).await?,
            )?)
        }
        "db_table_schema" => {
            let (_, sid) = resolve_db_session(rt, &req_str("connection")?).await?;
            let database = req_str("database")?;
            let table = req_str("table")?;
            Ok(serde_json::to_value(
                rt.db_manager.table_schema(&sid, &database, &table).await?,
            )?)
        }
        "db_query" => {
            let (_, sid) = resolve_db_session(rt, &req_str("connection")?).await?;
            let database = args
                .get("database")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty());
            let sql = req_str("sql")?;
            Ok(serde_json::to_value(
                rt.db_manager.execute_sql(&sid, database, &sql).await?,
            )?)
        }
        other => Err(anyhow!("Unknown tool: {other}")),
    }
}
