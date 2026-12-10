use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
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
use finalshell_core::{
    crypto::{secure_remove_file, write_secret_file, Vault},
    Database, HostConfig,
};
use finalshell_ssh::{sftp::shell_quote, SessionManager};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex, RwLock};
use tokio::task::JoinSet;
use uuid::Uuid;

const MAX_AUDIT_LOGS: usize = 200;
const DEFAULT_EXEC_MAX_CHARS: usize = 12_000;
const MAX_EXEC_MAX_CHARS: usize = 32_000;
const MAX_BG_JOBS: usize = 30;
const MAX_BG_OUTPUT_BYTES: usize = 128 * 1024;

const DEFAULT_UPLOAD_EXCLUDES: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    ".DS_Store",
    "__pycache__",
    ".venv",
    "venv",
    ".idea",
    ".vscode",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct McpPermissions {
    /// 查看主机列表、一键体检、系统信息与磁盘占用
    pub read_hosts_monitor: bool,
    /// 执行远程 Shell 命令（支持多机并发，带高危黑名单保护）
    pub ssh_exec: bool,
    /// 浏览远程目录与切片/过滤读取文本文件
    pub sftp_read: bool,
    /// 写入/局部修改/备份恢复远程文件及本地打包上传
    pub sftp_write: bool,
    /// 查看 Docker / Compose / Systemd / Crontab 状态与日志
    pub ops_read: bool,
    /// 控制 Docker / Compose / Systemd 服务与写入 Crontab
    pub ops_write: bool,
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
    pub args_summary: String,
    pub output_preview: String,
    pub est_tokens: u32,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpActiveCall {
    pub id: String,
    pub started_at_ms: u64,
    pub tool: String,
    pub target: String,
    pub args_summary: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpStateSnapshot {
    pub running: bool,
    pub bound_port: Option<u16>,
    pub endpoint: String,
    pub config: McpConfig,
    pub active_calls: Vec<McpActiveCall>,
    pub audit_logs: Vec<McpAuditEntry>,
}

struct BgJob {
    id: String,
    host_name: String,
    command: String,
    started_at_ms: u64,
    output: Mutex<String>,
    read_offset: Mutex<usize>,
    done: AtomicBool,
    exit_code: Mutex<Option<u32>>,
    error: Mutex<Option<String>>,
    cancel_tx: Mutex<Option<oneshot::Sender<()>>>,
}

struct ManagedTunnel {
    id: String,
    host_name: String,
    remote_host: String,
    remote_port: u16,
    local_port: u16,
    _tunnel: finalshell_ssh::LocalTunnel,
}

struct McpRuntime {
    db: Arc<Database>,
    sessions: Arc<SessionManager>,
    config: Arc<RwLock<McpConfig>>,
    active_calls: Arc<RwLock<Vec<McpActiveCall>>>,
    audit_logs: Arc<RwLock<VecDeque<McpAuditEntry>>>,
    active_host_id: Arc<RwLock<Option<String>>>,
    bg_jobs: Arc<RwLock<HashMap<String, Arc<BgJob>>>>,
    tunnels: Arc<RwLock<HashMap<String, ManagedTunnel>>>,
    on_change: Arc<RwLock<Option<Arc<dyn Fn() + Send + Sync>>>>,
}

impl McpRuntime {
    async fn notify_change(&self) {
        if let Some(cb) = self.on_change.read().await.clone() {
            cb();
        }
    }
}

pub struct McpController {
    config_path: PathBuf,
    runtime: Arc<McpRuntime>,
    running_port: Arc<RwLock<Option<u16>>>,
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
}

impl McpController {
    pub fn new(config_path: PathBuf, db: Arc<Database>, sessions: Arc<SessionManager>) -> Self {
        let cfg = load_config(&config_path, db.vault()).unwrap_or_default();
        let _ = save_config(&config_path, db.vault(), &cfg);
        Self {
            config_path,
            runtime: Arc::new(McpRuntime {
                db,
                sessions,
                config: Arc::new(RwLock::new(cfg)),
                active_calls: Arc::new(RwLock::new(Vec::new())),
                audit_logs: Arc::new(RwLock::new(VecDeque::with_capacity(MAX_AUDIT_LOGS))),
                active_host_id: Arc::new(RwLock::new(None)),
                bg_jobs: Arc::new(RwLock::new(HashMap::new())),
                tunnels: Arc::new(RwLock::new(HashMap::new())),
                on_change: Arc::new(RwLock::new(None)),
            }),
            running_port: Arc::new(RwLock::new(None)),
            shutdown_tx: Mutex::new(None),
        }
    }

    pub async fn set_on_change<F>(&self, cb: F)
    where
        F: Fn() + Send + Sync + 'static,
    {
        *self.runtime.on_change.write().await = Some(Arc::new(cb));
    }

    pub async fn set_active_host(&self, host_id: Option<String>) {
        *self.runtime.active_host_id.write().await = host_id.filter(|s| !s.trim().is_empty());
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
        let active_calls = self.runtime.active_calls.read().await.clone();
        let logs: Vec<McpAuditEntry> = self.runtime.audit_logs.read().await.iter().cloned().collect();
        McpStateSnapshot {
            running: bound_port.is_some(),
            bound_port,
            endpoint: format!("http://127.0.0.1:{port}/mcp"),
            config: cfg,
            active_calls,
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

        self.runtime.notify_change().await;
        Ok(self.snapshot().await)
    }

    pub async fn stop(&self) -> McpStateSnapshot {
        if let Some(tx) = self.shutdown_tx.lock().await.take() {
            let _ = tx.send(());
        }
        *self.running_port.write().await = None;
        self.runtime.tunnels.write().await.clear();
        {
            let mut cfg = self.runtime.config.write().await;
            cfg.enabled = false;
            let _ = save_config(&self.config_path, self.runtime.db.vault(), &cfg);
        }
        self.runtime.notify_change().await;
        self.snapshot().await
    }

    pub async fn clear_logs(&self) {
        self.runtime.audit_logs.write().await.clear();
        self.runtime.notify_change().await;
    }
}

const MCP_CONFIG_AAD: &[u8] = b"rustshell-mcp-config-v1";

fn load_config(enc_path: &PathBuf, vault: &Vault) -> Result<McpConfig> {
    if enc_path.exists() {
        let blob = std::fs::read(enc_path)?;
        let plain = vault.decrypt_with_aad(&blob, MCP_CONFIG_AAD)?;
        return Ok(serde_json::from_slice(&plain)?);
    }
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
                "version": "0.2.0"
            },
            "instructions": "RustShell AI 运维工作台 MCP（4 个低 Token 精简工具：server / exec / file / service）。\n准则：\n1. 省略 host 参数时自动指向桌面端当前激活的主机标签；不确定主机名时先调 server(action:'list')。\n2. 排障优先用 server(action:'inspect') 一次获取健康摘要、主机档案、告警、资源、端口、异常容器与失败服务。\n3. 改配置优先用 file(action:'patch') 局部替换（默认自动备份），读大文件用 start_line/end_line/grep 切片，传本地文件/目录用 file(action:'upload')。\n4. 查日志用 service(action:'logs') 配合 grep/tail；多机操作用 exec 的 hosts 或 group 并发执行。\n5. 完成部署或重要运维变更后，主动调 server(action:'note') 在主机档案中精简记录项目路径、服务架构、端口与禁忌，方便下次直接衔接。"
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

/// 精简为 4 个高密度核心工具，最小化每轮对话的 Schema Token 开销
fn build_tool_list(p: &McpPermissions) -> Vec<Value> {
    let mut tools = Vec::new();
    let host_prop = json!({
        "type": "string",
        "description": "主机名/ID/IP；省略则使用桌面端当前激活主机"
    });

    if p.read_hosts_monitor {
        tools.push(json!({
            "name": "server",
            "description": "主机列表、体检、档案与内网隧道：list | inspect(一键体检+读取主机档案) | sysinfo | disk_usage | note(写入/追加AI运维档案备注) | tunnel_open | tunnel_list | tunnel_close",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "inspect", "sysinfo", "disk_usage", "note", "tunnel_open", "tunnel_list", "tunnel_close"] },
                    "host": host_prop,
                    "path": { "type": "string", "description": "disk_usage 目标路径，默认 /" },
                    "depth": { "type": "integer", "description": "disk_usage 目录深度 1-4，默认 2" },
                    "notes": { "type": "string", "description": "note 要记录的主机档案内容（项目路径/架构/端口/禁忌，精简表述）" },
                    "mode": { "type": "string", "enum": ["append", "replace"], "description": "note 写入模式，默认 append 追加，整理重写时用 replace" },
                    "remote_port": { "type": "integer", "description": "tunnel_open 远端目标端口，如 3000 / 8080" },
                    "remote_host": { "type": "string", "description": "tunnel_open 远端目标地址，默认 127.0.0.1" },
                    "tunnel_id": { "type": "string", "description": "tunnel_close 隧道 ID，或 'all' 关闭全部" }
                },
                "required": ["action"]
            }
        }));
    }

    if p.ssh_exec {
        tools.push(json!({
            "name": "exec",
            "description": "执行远程 Shell 命令（单机/hosts多机/group分组并发；支持 stdin 喂入确认输入；长耗时构建可设 background=true 返回 job_id 增量轮询）",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "Shell 命令（轮询 job_id 时可省略）" },
                    "host": host_prop,
                    "hosts": { "type": "array", "items": { "type": "string" }, "description": "多主机并发执行列表" },
                    "group": { "type": "string", "description": "按分组名并发执行" },
                    "stdin": { "type": "string", "description": "可选，写入命令 stdin（用于 y/N 确认或菜单脚本）" },
                    "timeout_secs": { "type": "integer", "description": "同步超时秒数，默认 30，最大 300" },
                    "max_chars": { "type": "integer", "description": "最大返回字符数，默认 12000" },
                    "background": { "type": "boolean", "description": "设为 true 后台运行长任务并立即返回 job_id" },
                    "job_id": { "type": "string", "description": "查询或取消后台任务" },
                    "cancel": { "type": "boolean", "description": "配合 job_id=xxx 取消运行中的后台任务" }
                }
            }
        }));
    }

    if p.sftp_read || p.sftp_write {
        let mut actions: Vec<&str> = Vec::new();
        if p.sftp_read {
            actions.extend(["ls", "read", "download"]);
        }
        if p.sftp_write {
            actions.extend(["write", "patch", "restore", "upload", "mkdir", "rm", "chmod"]);
        }
        tools.push(json!({
            "name": "file",
            "description": "SFTP 文件操作：ls | read(切片/grep) | download(拉取到本地) | write | patch(局部替换,默认备份) | restore(回滚) | upload(目录自动tar+gz且默认排除node_modules/.git) | mkdir | rm | chmod；read/write/patch/restore 支持 sudo=true 提权",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": actions },
                    "host": host_prop,
                    "path": { "type": "string", "description": "远程文件/目录路径" },
                    "sudo": { "type": "boolean", "description": "非 root 账号读写系统配置(如 /etc/nginx)时设为 true 安全提权" },
                    "start_line": { "type": "integer", "description": "read 起始行(1起)" },
                    "end_line": { "type": "integer", "description": "read 结束行(含)" },
                    "grep": { "type": "string", "description": "read 关键词过滤(忽略大小写)" },
                    "content": { "type": "string", "description": "write 完整内容" },
                    "old_text": { "type": "string", "description": "patch 要替换的原文" },
                    "new_text": { "type": "string", "description": "patch 替换后的新文本" },
                    "replace_all": { "type": "boolean", "description": "patch 是否替换全部匹配，默认 false" },
                    "backup": { "type": "boolean", "description": "写入前自动备份（patch 默认 true，write 默认 false）" },
                    "backup_path": { "type": "string", "description": "restore 指定备份路径，省略则恢复最新备份" },
                    "local_path": { "type": "string", "description": "upload/download 本地文件或目录路径" },
                    "is_dir": { "type": "boolean", "description": "download 远端为目录时设为 true 自动打包解压" },
                    "exclude": { "type": "array", "items": { "type": "string" }, "description": "upload 目录时额外排除的名称列表" },
                    "mode": { "type": "string", "description": "chmod 八进制权限，如 644 / 755" },
                    "recursive": { "type": "boolean", "description": "chmod 是否递归" }
                },
                "required": ["action"]
            }
        }));
    }

    if p.ops_read || p.ops_write {
        let mut actions: Vec<&str> = Vec::new();
        if p.ops_read {
            actions.extend(["list", "logs", "inspect"]);
        }
        if p.ops_write {
            actions.extend(["start", "stop", "restart", "reload", "up", "down", "pull", "save"]);
        }
        tools.push(json!({
            "name": "service",
            "description": "统一管理 Docker / Compose / Systemd / Crontab：支持状态筛选、精简 inspect、带 grep 与重复行折叠的 logs、启停编排与定时任务保存",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["docker", "compose", "systemd", "cron"] },
                    "action": { "type": "string", "enum": actions },
                    "host": host_prop,
                    "target": { "type": "string", "description": "容器名/ID、Compose配置文件路径或Systemd服务名" },
                    "state": { "type": "string", "description": "list 状态过滤，如 running/exited/failed/active" },
                    "grep": { "type": "string", "description": "list 或 logs 关键词过滤(忽略大小写)" },
                    "tail": { "type": "integer", "description": "logs 末尾行数，默认 80，最大 500" },
                    "since": { "type": "string", "description": "logs 时间窗口，如 10m / 1h" },
                    "content": { "type": "string", "description": "cron save 时的完整 crontab 内容" }
                },
                "required": ["kind", "action"]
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
    args_summary: String,
    output_preview: String,
    est_tokens: u32,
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
        args_summary,
        output_preview,
        est_tokens,
        elapsed_ms,
    });
    drop(logs);
    rt.notify_change().await;
}

fn summarize_args(name: &str, args: &Value) -> String {
    let get = |k: &str| args.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
    let summary = match name {
        "exec" => {
            if let Some(jid) = get("job_id") {
                if args.get("cancel").and_then(|v| v.as_bool()).unwrap_or(false) {
                    format!("cancel {jid}")
                } else {
                    format!("poll {jid}")
                }
            } else {
                let bg = if args.get("background").and_then(|v| v.as_bool()).unwrap_or(false) {
                    "[bg] "
                } else {
                    ""
                };
                format!("{bg}{}", get("command").unwrap_or(""))
            }
        }
        "file" => {
            let action = get("action").unwrap_or("");
            let path = get("path").unwrap_or(".");
            let sudo_prefix = if args.get("sudo").and_then(|v| v.as_bool()).unwrap_or(false) {
                "[sudo] "
            } else {
                ""
            };
            match action {
                "upload" => format!("{} -> {path}", get("local_path").unwrap_or("")),
                "download" => format!("{path} -> {}", get("local_path").unwrap_or("")),
                "read" => {
                    if let Some(g) = get("grep") {
                        format!("{sudo_prefix}{path} (grep: {g})")
                    } else if let Some(s) = args.get("start_line").and_then(|v| v.as_u64()) {
                        let e = args.get("end_line").and_then(|v| v.as_u64()).map(|n| n.to_string()).unwrap_or_else(|| "eof".into());
                        format!("{sudo_prefix}{path} (L{s}-L{e})")
                    } else {
                        format!("{sudo_prefix}{path}")
                    }
                }
                "chmod" => format!("{} {path}", get("mode").unwrap_or("")),
                _ => format!("{sudo_prefix}{path}"),
            }
        }
        "service" => {
            let target = get("target").unwrap_or("");
            let grep = get("grep");
            let state = get("state");
            let mut parts = Vec::new();
            if !target.is_empty() {
                parts.push(target.to_string());
            }
            if let Some(st) = state {
                parts.push(format!("state={st}"));
            }
            if let Some(g) = grep {
                parts.push(format!("grep={g}"));
            }
            parts.join(" · ")
        }
        "server" => {
            let action = get("action").unwrap_or("list");
            match action {
                "disk_usage" => get("path").unwrap_or("/").to_string(),
                "note" => {
                    let mode = get("mode").unwrap_or("append");
                    let preview = get("notes").unwrap_or("");
                    format!("[{mode}] {preview}")
                }
                "tunnel_open" => {
                    let rh = get("remote_host").unwrap_or("127.0.0.1");
                    let rp = args.get("remote_port").and_then(|v| v.as_u64()).unwrap_or(0);
                    format!("-> {rh}:{rp}")
                }
                "tunnel_close" => get("tunnel_id").unwrap_or("").to_string(),
                _ => String::new(),
            }
        }
        _ => String::new(),
    };
    truncate_head_tail(&summary, 160)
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

async fn resolve_host_config(rt: &McpRuntime, query: Option<&str>) -> Result<HostConfig> {
    let hosts = rt.db.list_hosts()?;
    if let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) {
        return hosts
            .into_iter()
            .find(|h| h.id == q || h.name == q || h.host == q)
            .ok_or_else(|| anyhow!("未找到匹配的主机配置: {q}"));
    }

    if let Some(active_id) = rt.active_host_id.read().await.clone() {
        if let Some(h) = hosts.iter().find(|h| h.id == active_id) {
            return Ok(h.clone());
        }
    }

    if hosts.len() == 1 {
        return Ok(hosts.into_iter().next().unwrap());
    }

    Err(anyhow!(
        "请指定 host 参数（桌面端当前未选中活跃主机，可先调用 server(action:'list') 查看主机名）"
    ))
}

fn is_transport_error(msg: &str) -> bool {
    let lower = msg.to_lowercase();
    [
        "broken pipe",
        "connection reset",
        "channel open",
        "channel closed",
        "unexpected eof",
        "disconnect",
        "session not found",
        "send error",
        "closed channel",
        "eof",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

async fn resolve_host_session_with_secret(
    rt: &McpRuntime,
    query: Option<&str>,
) -> Result<(HostConfig, String, Option<String>)> {
    let matched = resolve_host_config(rt, query).await?;
    let (cfg, secret) = rt.db.get_host_with_secret(&matched.id)?;
    let sid = rt.sessions.ensure_host_session(&cfg, secret.clone()).await?;
    Ok((cfg, sid, secret))
}

async fn resolve_host_session(
    rt: &McpRuntime,
    query: Option<&str>,
) -> Result<(HostConfig, String)> {
    let (cfg, sid, _) = resolve_host_session_with_secret(rt, query).await?;
    Ok((cfg, sid))
}

async fn handle_tool_call(
    rt: &McpRuntime,
    name: &str,
    args: Value,
) -> std::result::Result<Value, (i32, String)> {
    let start = Instant::now();
    let perms = rt.config.read().await.permissions.clone();
    let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let kind = args.get("kind").and_then(|v| v.as_str()).unwrap_or("");

    let audit_tool = if !kind.is_empty() && !action.is_empty() {
        format!("{name}.{kind}.{action}")
    } else if !action.is_empty() {
        format!("{name}.{action}")
    } else {
        name.to_string()
    };

    let target = if let Some(h) = args.get("host").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
        h.to_string()
    } else if let Some(g) = args.get("group").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
        format!("group:{g}")
    } else if let Some(arr) = args.get("hosts").and_then(|v| v.as_array()) {
        format!("{} hosts", arr.len())
    } else if name == "server" && action == "list" {
        "all".to_string()
    } else {
        resolve_host_config(rt, None)
            .await
            .map(|h| h.name)
            .unwrap_or_else(|_| "active".to_string())
    };

    let args_summary = summarize_args(name, &args);

    // 1. 严格权限检查
    let allowed = match name {
        "server" => perms.read_hosts_monitor,
        "exec" => perms.ssh_exec,
        "file" => match action {
            "ls" | "read" | "download" => perms.sftp_read,
            "write" | "patch" | "restore" | "upload" | "mkdir" | "rm" | "chmod" => perms.sftp_write,
            _ => perms.sftp_read || perms.sftp_write,
        },
        "service" => match action {
            "list" | "logs" | "inspect" => perms.ops_read,
            "start" | "stop" | "restart" | "reload" | "up" | "down" | "pull" | "save" => {
                perms.ops_write
            }
            _ => perms.ops_read || perms.ops_write,
        },
        _ => {
            return Err((-32602, format!("Unknown tool: {name}")));
        }
    };

    if !allowed {
        let msg = format!("权限不足：桌面端 MCP Server 未开启 `{audit_tool}` 所需权限");
        push_audit(
            rt,
            &audit_tool,
            &target,
            "denied",
            msg.clone(),
            args_summary,
            msg.clone(),
            0,
            start.elapsed().as_millis() as u64,
        )
        .await;
        return Ok(json!({
            "content": [{ "type": "text", "text": msg }],
            "isError": true
        }));
    }

    // 2. 登记实时执行中状态并推送给桌面端动态流
    let call_id = Uuid::new_v4().to_string();
    {
        rt.active_calls.write().await.push(McpActiveCall {
            id: call_id.clone(),
            started_at_ms: now_ms(),
            tool: audit_tool.clone(),
            target: target.clone(),
            args_summary: args_summary.clone(),
        });
    }
    rt.notify_change().await;

    // 3. 执行工具（遇到空闲断线/僵尸会话错误时，自动剔除失效连接并静默重连重试 1 次）
    let mut exec_res = dispatch_tool(rt, name, &args).await;
    if let Err(ref e) = exec_res {
        if is_transport_error(&e.to_string()) {
            let host_arg = args.get("host").and_then(|v| v.as_str());
            if let Ok(cfg) = resolve_host_config(rt, host_arg).await {
                rt.sessions.evict_host_sessions(&cfg.id).await;
                exec_res = dispatch_tool(rt, name, &args).await;
            }
        }
    }
    let elapsed = start.elapsed().as_millis() as u64;

    {
        rt.active_calls.write().await.retain(|c| c.id != call_id);
    }

    match exec_res {
        Ok(text) => {
            let approx_tok = ((text.chars().count() / 3).max(1)) as u32;
            let preview = truncate_head_tail(&text, 500);
            push_audit(
                rt,
                &audit_tool,
                &target,
                "ok",
                format!("成功 (~{approx_tok} tok)"),
                args_summary,
                preview,
                approx_tok,
                elapsed,
            )
            .await;
            Ok(json!({
                "content": [{ "type": "text", "text": text }],
                "isError": false
            }))
        }
        Err(e) => {
            let msg = e.to_string();
            push_audit(
                rt,
                &audit_tool,
                &target,
                "error",
                msg.clone(),
                args_summary,
                msg.clone(),
                0,
                elapsed,
            )
            .await;
            Ok(json!({
                "content": [{ "type": "text", "text": format!("执行失败: {msg}") }],
                "isError": true
            }))
        }
    }
}

async fn dispatch_tool(rt: &McpRuntime, name: &str, args: &Value) -> Result<String> {
    match name {
        "server" => handle_server(rt, args).await,
        "exec" => handle_exec(rt, args).await,
        "file" => handle_file(rt, args).await,
        "service" => handle_service(rt, args).await,
        other => Err(anyhow!("Unknown tool: {other}")),
    }
}

// ============================================================================
// 1. server 工具：list / inspect / sysinfo / disk_usage
// ============================================================================

async fn handle_server(rt: &McpRuntime, args: &Value) -> Result<String> {
    let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("list");
    let host_arg = args.get("host").and_then(|v| v.as_str());

    match action {
        "list" => {
            let hosts = rt.db.list_hosts()?;
            let connected = rt.sessions.connected_host_ids();
            let active_id = rt.active_host_id.read().await.clone();
            let active_name = active_id
                .as_deref()
                .and_then(|id| hosts.iter().find(|h| h.id == id))
                .map(|h| h.name.as_str())
                .unwrap_or("none");

            if hosts.is_empty() {
                return Ok("# Hosts (0)\n暂无已配置主机".to_string());
            }

            let mut out = format!("# Hosts ({}, active={active_name})\n", hosts.len());
            out.push_str("NAME | GROUP | ADDR | USER | STATUS | ARCHIVE\n");
            for h in hosts {
                let mark = if active_id.as_deref() == Some(h.id.as_str()) {
                    " *"
                } else {
                    ""
                };
                let st = if connected.contains(&h.id) {
                    "connected"
                } else {
                    "idle"
                };
                let note_preview = h
                    .notes
                    .as_deref()
                    .map(|n| {
                        let one_line = n.replace(['\r', '\n'], " ");
                        let chars: Vec<char> = one_line.chars().collect();
                        if chars.len() > 60 {
                            format!("{}...", chars[..60].iter().collect::<String>())
                        } else {
                            one_line
                        }
                    })
                    .unwrap_or_else(|| "-".to_string());
                out.push_str(&format!(
                    "{}{} | {} | {}:{} | {} | {} | {}\n",
                    h.name, mark, h.group_name, h.host, h.port, h.username, st, note_preview
                ));
            }
            Ok(out.trim_end().to_string())
        }

        "inspect" => {
            let (cfg, sid) = resolve_host_session(rt, host_arg).await?;
            // 单连接并发：标准监控采样（已含 CPU 细分 / Cache / DiskIO / Inode）+ 失败服务 / 容器概览
            let extra_cmd = r#"
echo "===FAILED_SVC==="; if command -v systemctl >/dev/null 2>&1; then systemctl list-units --type=service --state=failed --no-legend --no-pager 2>/dev/null | awk '{print $1}' | head -n 10; fi
echo "===DOCKER_SUM==="; if command -v docker >/dev/null 2>&1; then docker ps -a --format '{{.State}}\t{{.Names}}' 2>/dev/null | head -n 50; fi
"#;
            let (metrics_res, extra_res) = tokio::join!(
                rt.sessions.sample_metrics(&sid),
                rt.sessions.exec_with_timeout(&sid, extra_cmd, 15, 32 * 1024)
            );
            let m = metrics_res?;
            let extra_raw = extra_res.map(|(s, _, _, _)| s).unwrap_or_default();
            Ok(format_inspect_report(&cfg, &m, &extra_raw))
        }

        "sysinfo" => {
            let (cfg, sid) = resolve_host_session(rt, host_arg).await?;
            let info = rt.sessions.system_info(&sid).await?;
            Ok(format!(
                "# SysInfo: {} ({})\nHost: {}\nOS: {}\nKernel: {}\nArch: {}\nCPU: {} ({} cores)\nRAM: {}\nUptime: {}",
                cfg.name,
                cfg.host,
                info.hostname,
                info.os_name,
                info.kernel,
                info.arch,
                if info.cpu_model.is_empty() { "-" } else { &info.cpu_model },
                info.cpu_cores,
                format_kb(info.mem_total_kb),
                format_uptime(info.uptime_secs),
            ))
        }

        "disk_usage" => {
            let (cfg, sid) = resolve_host_session(rt, host_arg).await?;
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("/");
            let depth = args
                .get("depth")
                .and_then(|v| v.as_u64())
                .unwrap_or(2)
                .clamp(1, 4);
            let q = shell_quote(path);
            let cmd = format!(
                "(du -xh --max-depth={depth} {q} 2>/dev/null || du -xh -d {depth} {q} 2>/dev/null) | sort -rh | head -n 15"
            );
            let (stdout, stderr, _, _) = rt
                .sessions
                .exec_with_timeout(&sid, &cmd, 30, 16 * 1024)
                .await?;
            let body = stdout.trim();
            if body.is_empty() {
                return Err(anyhow!(
                    "无法统计目录占用: {}",
                    stderr.trim()
                ));
            }
            Ok(format!("# DiskUsage: {} ({path}, depth={depth})\n{body}", cfg.name))
        }

        "note" => {
            let cfg = resolve_host_config(rt, host_arg).await?;
            let mode = args
                .get("mode")
                .and_then(|v| v.as_str())
                .unwrap_or("append");
            let incoming = args
                .get("notes")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();

            let merged = match mode {
                "replace" => {
                    if incoming.is_empty() {
                        None
                    } else {
                        Some(incoming.to_string())
                    }
                }
                _ => {
                    if incoming.is_empty() {
                        return Err(anyhow!("缺少必填参数: notes"));
                    }
                    match cfg.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        Some(existing) => Some(format!("{existing}\n{incoming}")),
                        None => Some(incoming.to_string()),
                    }
                }
            };

            let final_notes = merged.map(|s| {
                let chars: Vec<char> = s.chars().collect();
                if chars.len() > 4000 {
                    chars[chars.len() - 4000..].iter().collect()
                } else {
                    s
                }
            });

            let saved = rt.db.update_host_notes(&cfg.id, final_notes)?;
            let len = saved.notes.as_deref().map(|s| s.chars().count()).unwrap_or(0);
            Ok(format!(
                "OK note({mode}) {} (archive={len} chars)",
                saved.name
            ))
        }

        "tunnel_open" => {
            let remote_port = args
                .get("remote_port")
                .and_then(|v| v.as_u64())
                .filter(|&p| p >= 1 && p <= 65535)
                .ok_or_else(|| anyhow!("缺少有效的 remote_port (1~65535)"))?
                as u16;
            let remote_host = args
                .get("remote_host")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("127.0.0.1")
                .to_string();
            let matched = resolve_host_config(rt, host_arg).await?;
            let (cfg, secret) = rt.db.get_host_with_secret(&matched.id)?;
            let tunnel = rt
                .sessions
                .open_local_tunnel(&cfg, secret, &remote_host, remote_port)
                .await?;
            let local_port = tunnel.local_port;
            let id = format!("tun_{}", &Uuid::new_v4().simple().to_string()[..8]);
            rt.tunnels.write().await.insert(
                id.clone(),
                ManagedTunnel {
                    id: id.clone(),
                    host_name: cfg.name.clone(),
                    remote_host: remote_host.clone(),
                    remote_port,
                    local_port,
                    _tunnel: tunnel,
                },
            );
            Ok(format!(
                "OK tunnel={id} | local=127.0.0.1:{local_port} -> {} ({remote_host}:{remote_port})",
                cfg.name
            ))
        }

        "tunnel_list" => {
            let map = rt.tunnels.read().await;
            if map.is_empty() {
                return Ok("# Tunnels (0)\n暂无活跃端口转发隧道".to_string());
            }
            let mut out = format!("# Tunnels ({})\nID | LOCAL | TARGET\n", map.len());
            for t in map.values() {
                out.push_str(&format!(
                    "{} | 127.0.0.1:{} | {} ({}:{})\n",
                    t.id, t.local_port, t.host_name, t.remote_host, t.remote_port
                ));
            }
            Ok(out.trim_end().to_string())
        }

        "tunnel_close" => {
            let tid = req_str(args, "tunnel_id")?;
            let mut map = rt.tunnels.write().await;
            if tid == "all" {
                let n = map.len();
                map.clear();
                return Ok(format!("OK closed all tunnels ({n})"));
            }
            if map.remove(&tid).is_some() {
                Ok(format!("OK closed tunnel={tid}"))
            } else {
                Err(anyhow!("未找到隧道: {tid}"))
            }
        }

        other => Err(anyhow!("不支持的 server action: {other}")),
    }
}

// ============================================================================
// 2. exec 工具：单机 / 多机 / 分组并发 + 后台长任务模式(job_id) + 去 ANSI + 头尾截断
// ============================================================================

async fn handle_exec(rt: &McpRuntime, args: &Value) -> Result<String> {
    let max_chars = args
        .get("max_chars")
        .and_then(|v| v.as_u64())
        .unwrap_or(DEFAULT_EXEC_MAX_CHARS as u64)
        .clamp(500, MAX_EXEC_MAX_CHARS as u64) as usize;

    // A. 轮询或取消后台长任务
    if let Some(job_id) = args
        .get("job_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let job = rt
            .bg_jobs
            .read()
            .await
            .get(job_id)
            .cloned()
            .ok_or_else(|| anyhow!("未找到后台任务: {job_id}"))?;

        if args.get("cancel").and_then(|v| v.as_bool()).unwrap_or(false) {
            if let Some(tx) = job.cancel_tx.lock().await.take() {
                let _ = tx.send(());
                return Ok(format!("OK cancelled job={job_id} ({})", job.host_name));
            }
            return Ok(format!("Job {job_id} already finished"));
        }

        let elapsed_secs = now_ms().saturating_sub(job.started_at_ms) / 1000;
        let done = job.done.load(Ordering::SeqCst);
        let exit_code = *job.exit_code.lock().await;
        let err_msg = job.error.lock().await.clone();

        let delta = {
            let buf = job.output.lock().await;
            let mut offset = job.read_offset.lock().await;
            let start = (*offset).min(buf.len());
            let slice = buf[start..].to_string();
            *offset = buf.len();
            slice
        };

        let status_str = if !done {
            format!("running, {elapsed_secs}s")
        } else if let Some(ref e) = err_msg {
            format!("error: {e}, {elapsed_secs}s")
        } else {
            format!(
                "done, exit={}, {elapsed_secs}s",
                exit_code
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "?".into())
            )
        };

        let cleaned = if delta.trim().is_empty() {
            if done {
                "(no more output)".to_string()
            } else {
                "(running, no new output yet)".to_string()
            }
        } else {
            process_logs(&delta, None, max_chars)
        };

        return Ok(format!(
            "# Job {} ({} | {})\nCmd: {}\n{}",
            job.id,
            job.host_name,
            status_str,
            truncate_head_tail(&job.command, 120),
            cleaned
        ));
    }

    let cmd = req_str(args, "command")?;
    if is_dangerous_command(&cmd) {
        return Err(anyhow!("高危命令已被安全策略拦截: {cmd}"));
    }

    // B. 启动后台长任务（彻底避免 MCP 客户端 60s 超时）
    if args
        .get("background")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        let host_arg = args.get("host").and_then(|v| v.as_str());
        let (cfg, sid) = resolve_host_session(rt, host_arg).await?;
        let job_id = format!("bg_{}", &Uuid::new_v4().simple().to_string()[..8]);
        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        let job = Arc::new(BgJob {
            id: job_id.clone(),
            host_name: cfg.name.clone(),
            command: cmd.clone(),
            started_at_ms: now_ms(),
            output: Mutex::new(String::new()),
            read_offset: Mutex::new(0),
            done: AtomicBool::new(false),
            exit_code: Mutex::new(None),
            error: Mutex::new(None),
            cancel_tx: Mutex::new(Some(cancel_tx)),
        });

        {
            let mut jobs = rt.bg_jobs.write().await;
            if jobs.len() >= MAX_BG_JOBS {
                if let Some(oldest_done) = jobs
                    .iter()
                    .filter(|(_, j)| j.done.load(Ordering::SeqCst))
                    .min_by_key(|(_, j)| j.started_at_ms)
                    .map(|(k, _)| k.clone())
                {
                    jobs.remove(&oldest_done);
                }
            }
            jobs.insert(job_id.clone(), Arc::clone(&job));
        }

        let sessions = Arc::clone(&rt.sessions);
        let job_bg = Arc::clone(&job);
        let cmd_bg = cmd.clone();
        tokio::spawn(async move {
            let res = sessions
                .exec_stream(&sid, &cmd_bg, cancel_rx, |chunk| {
                    if let Ok(mut buf) = job_bg.output.try_lock() {
                        buf.push_str(chunk);
                        if buf.len() > MAX_BG_OUTPUT_BYTES {
                            let trim = buf.len() - MAX_BG_OUTPUT_BYTES;
                            let cut = buf
                                .char_indices()
                                .find(|&(idx, _)| idx >= trim)
                                .map(|(idx, _)| idx)
                                .unwrap_or(0);
                            buf.drain(..cut);
                            if let Ok(mut off) = job_bg.read_offset.try_lock() {
                                *off = off.saturating_sub(cut);
                            }
                        }
                    }
                })
                .await;
            match res {
                Ok(code) => *job_bg.exit_code.lock().await = code,
                Err(e) => *job_bg.error.lock().await = Some(e.to_string()),
            }
            let _ = job_bg.cancel_tx.lock().await.take();
            job_bg.done.store(true, Ordering::SeqCst);
        });

        return Ok(format!(
            "OK started job={job_id} on {}. Poll with exec(job_id:'{job_id}') or cancel with cancel=true.",
            cfg.name
        ));
    }

    let timeout = args
        .get("timeout_secs")
        .and_then(|v| v.as_u64())
        .unwrap_or(30)
        .clamp(1, 300);

    // 解析目标主机列表（支持 group / hosts / host / 活跃主机）
    let targets: Vec<HostConfig> = if let Some(group) = args
        .get("group")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let matched: Vec<HostConfig> = rt
            .db
            .list_hosts()?
            .into_iter()
            .filter(|h| h.group_name == group)
            .collect();
        if matched.is_empty() {
            return Err(anyhow!("分组 `{group}` 下没有主机"));
        }
        matched
    } else if let Some(arr) = args.get("hosts").and_then(|v| v.as_array()) {
        let mut list = Vec::new();
        for item in arr {
            if let Some(q) = item.as_str() {
                list.push(resolve_host_config(rt, Some(q)).await?);
            }
        }
        if list.is_empty() {
            return Err(anyhow!("hosts 列表为空"));
        }
        list
    } else {
        let host_arg = args.get("host").and_then(|v| v.as_str());
        vec![resolve_host_config(rt, host_arg).await?]
    };

    if targets.len() == 1 {
        let cfg = &targets[0];
        let (full_cfg, secret) = rt.db.get_host_with_secret(&cfg.id)?;
        let sid = rt.sessions.ensure_host_session(&full_cfg, secret).await?;
        let stdin_str = args.get("stdin").and_then(|v| v.as_str());
        let (stdout, stderr, exit_code, truncated) = if let Some(input) = stdin_str {
            rt.sessions
                .exec_with_stdin(&sid, &cmd, input.as_bytes(), timeout, max_chars * 4)
                .await?
        } else {
            rt.sessions
                .exec_with_timeout(&sid, &cmd, timeout, max_chars * 4)
                .await?
        };
        return Ok(format_exec_output(
            &full_cfg.name,
            exit_code,
            &stdout,
            &stderr,
            truncated,
            max_chars,
        ));
    }

    // 多主机并发执行，按主机分配字符预算防止上下文爆炸
    let per_host_budget = (max_chars / targets.len()).max(800);
    let mut set = JoinSet::new();
    for cfg in targets {
        let db = Arc::clone(&rt.db);
        let sessions = Arc::clone(&rt.sessions);
        let cmd_clone = cmd.clone();
        set.spawn(async move {
            let name = cfg.name.clone();
            let res: Result<String> = async {
                let (full_cfg, secret) = db.get_host_with_secret(&cfg.id)?;
                let sid = sessions.ensure_host_session(&full_cfg, secret).await?;
                let (stdout, stderr, exit_code, truncated) = sessions
                    .exec_with_timeout(&sid, &cmd_clone, timeout, per_host_budget * 4)
                    .await?;
                Ok(format_exec_output(
                    &name,
                    exit_code,
                    &stdout,
                    &stderr,
                    truncated,
                    per_host_budget,
                ))
            }
            .await;
            (name, res)
        });
    }

    let mut sections = Vec::new();
    while let Some(joined) = set.join_next().await {
        match joined {
            Ok((_, Ok(text))) => sections.push(text),
            Ok((name, Err(e))) => sections.push(format!("=== {name} [ERROR] ===\n{e}")),
            Err(e) => sections.push(format!("=== [JOIN ERROR] ===\n{e}")),
        }
    }
    sections.sort();
    Ok(sections.join("\n\n"))
}

// ============================================================================
// 3. file 工具：ls / read / download / write / patch / restore / upload / mkdir / rm / chmod
// ============================================================================

async fn run_sudo_cmd(
    rt: &McpRuntime,
    sid: &str,
    secret: Option<&str>,
    inner_cmd: &str,
    timeout_secs: u64,
    max_bytes: usize,
) -> Result<(String, String, Option<u32>)> {
    let q = shell_quote(inner_cmd);
    let nopass_cmd = format!("sudo -n sh -c {q}");
    let (out, err, code, _) = rt
        .sessions
        .exec_with_timeout(sid, &nopass_cmd, timeout_secs, max_bytes)
        .await?;
    if code == Some(0) {
        return Ok((out, err, code));
    }
    let lower_err = err.to_lowercase();
    let needs_pw = lower_err.contains("password") || lower_err.contains("a terminal");
    if needs_pw {
        if let Some(pwd) = secret.filter(|s| !s.is_empty()) {
            let pass_cmd = format!("sudo -S -p '' sh -c {q}");
            let stdin_bytes = format!("{pwd}\n");
            let (out2, err2, code2, _) = rt
                .sessions
                .exec_with_stdin(sid, &pass_cmd, stdin_bytes.as_bytes(), timeout_secs, max_bytes)
                .await?;
            return Ok((out2, err2, code2));
        }
    }
    Ok((out, err, code))
}

async fn write_remote_text_maybe_sudo(
    rt: &McpRuntime,
    sid: &str,
    secret: Option<&str>,
    path: &str,
    content: &str,
    sudo: bool,
    backup: bool,
) -> Result<Option<String>> {
    if !sudo {
        let backup_path = if backup {
            create_remote_backup(rt, sid, path).await?
        } else {
            None
        };
        rt.sessions.sftp_write_text(sid, path, content).await?;
        return Ok(backup_path);
    }

    // 提权写入：先通过 SFTP 写到临时文件（避免二进制/换行/密码混流），再由 sudo 原子覆盖并清理临时文件
    let tmp_path = format!("/tmp/.rustshell_tmp_{}", Uuid::new_v4().simple());
    rt.sessions.sftp_write_text(sid, &tmp_path, content).await?;
    let ts = now_ms() / 1000;
    let backup_path = format!("{path}.rustshell.bak.{ts}");
    let q_tmp = shell_quote(&tmp_path);
    let q_dst = shell_quote(path);
    let q_bak = shell_quote(&backup_path);

    let inner = if backup {
        format!(
            "backed=''; if [ -f {q_dst} ]; then cp -p {q_dst} {q_bak} && backed=1; fi; cat {q_tmp} > {q_dst} && rm -f {q_tmp} && [ -n \"$backed\" ] && echo BACKED_UP || true"
        )
    } else {
        format!("cat {q_tmp} > {q_dst} && rm -f {q_tmp}")
    };
    let (stdout, stderr, code) = run_sudo_cmd(rt, sid, secret, &inner, 20, 8192).await?;
    if code.unwrap_or(1) != 0 {
        let _ = rt.sessions.sftp_fast_delete(sid, &tmp_path).await;
        return Err(anyhow!("sudo 写入失败: {}", stderr.trim()));
    }
    if backup && stdout.contains("BACKED_UP") {
        Ok(Some(backup_path))
    } else {
        Ok(None)
    }
}

async fn handle_file(rt: &McpRuntime, args: &Value) -> Result<String> {
    let action = req_str(args, "action")?;
    let host_arg = args.get("host").and_then(|v| v.as_str());
    let sudo = args.get("sudo").and_then(|v| v.as_bool()).unwrap_or(false);
    let (cfg, sid, secret) = resolve_host_session_with_secret(rt, host_arg).await?;

    match action.as_str() {
        "ls" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(".");
            let listing = rt.sessions.sftp_list_dir(&sid, path).await?;
            let total = listing.entries.len();
            let limit = 200usize;
            let mut out = format!("# LS {}:{} ({total} items)\n", cfg.name, listing.path);
            for e in listing.entries.iter().take(limit) {
                let kind = if e.is_dir { "d" } else { "f" };
                let size = if e.is_dir {
                    "-".to_string()
                } else {
                    format_bytes(e.size)
                };
                let perm = e
                    .permissions
                    .map(|p| format!("{:04o}", p & 0o7777))
                    .unwrap_or_else(|| "----".to_string());
                out.push_str(&format!("{kind} {perm} {:>7} {}\n", size, e.name));
            }
            if total > limit {
                out.push_str(&format!("...({} more entries omitted)\n", total - limit));
            }
            Ok(out.trim_end().to_string())
        }

        "read" => {
            let path = req_str(args, "path")?;
            let content = if sudo {
                let inner = format!("cat {}", shell_quote(&path));
                let (stdout, stderr, code) =
                    run_sudo_cmd(rt, &sid, secret.as_deref(), &inner, 20, 2 * 1024 * 1024).await?;
                if code.unwrap_or(1) != 0 {
                    return Err(anyhow!("sudo 读取失败: {}", stderr.trim()));
                }
                stdout
            } else {
                rt.sessions.sftp_read_text(&sid, &path).await?
            };
            let lines: Vec<&str> = content.lines().collect();
            let total_lines = lines.len();
            let grep = args
                .get("grep")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty());

            let start = args
                .get("start_line")
                .and_then(|v| v.as_u64())
                .unwrap_or(1)
                .max(1) as usize;
            let default_end = (start + 199).min(total_lines.max(1));
            let end = args
                .get("end_line")
                .and_then(|v| v.as_u64())
                .map(|v| (v as usize).min(total_lines))
                .unwrap_or_else(|| if grep.is_some() { total_lines } else { default_end });

            let mut out = String::new();
            let mut shown = 0usize;
            let max_shown = 250usize;

            for (idx, line) in lines.iter().enumerate() {
                let lineno = idx + 1;
                if lineno < start || lineno > end {
                    continue;
                }
                if let Some(ref kw) = grep {
                    if !line.to_lowercase().contains(kw) {
                        continue;
                    }
                }
                if shown >= max_shown {
                    out.push_str(&format!(
                        "...(reached {max_shown} lines limit; use start_line/end_line or grep)\n"
                    ));
                    break;
                }
                out.push_str(&format!("{lineno}: {line}\n"));
                shown += 1;
            }

            let header = match grep {
                Some(ref kw) => format!(
                    "# READ {}:{} ({total_lines}L, grep='{kw}', matched={shown})\n",
                    cfg.name, path
                ),
                None => format!(
                    "# READ {}:{} (L{}-L{} of {total_lines}L)\n",
                    cfg.name,
                    path,
                    start.min(total_lines.max(1)),
                    end.min(total_lines),
                ),
            };
            Ok(truncate_head_tail(
                &format!("{header}{out}").trim_end(),
                DEFAULT_EXEC_MAX_CHARS,
            ))
        }

        "download" => {
            let remote_path = req_str(args, "path")?;
            let local_path = req_str(args, "local_path")?;
            let is_dir = args
                .get("is_dir")
                .and_then(|v| v.as_bool())
                .unwrap_or_else(|| remote_path.ends_with('/'));
            if is_dir {
                let bytes = rt
                    .sessions
                    .sftp_pack_download(&sid, &remote_path, &local_path)
                    .await?;
                Ok(format!(
                    "OK pack_download {}:{} -> {local_path} ({} compressed)",
                    cfg.name,
                    remote_path,
                    format_bytes(bytes)
                ))
            } else {
                let bytes = rt
                    .sessions
                    .sftp_download(&sid, &remote_path, &local_path, |_| {})
                    .await?;
                Ok(format!(
                    "OK download {}:{} -> {local_path} ({})",
                    cfg.name,
                    remote_path,
                    format_bytes(bytes)
                ))
            }
        }

        "write" => {
            let path = req_str(args, "path")?;
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("缺少必填参数: content"))?;
            let backup = args.get("backup").and_then(|v| v.as_bool()).unwrap_or(false);
            let backup_path = write_remote_text_maybe_sudo(
                rt,
                &sid,
                secret.as_deref(),
                &path,
                content,
                sudo,
                backup,
            )
            .await?;
            let tag = if sudo { "write(sudo)" } else { "write" };
            match backup_path {
                Some(bp) => Ok(format!(
                    "OK {tag} {}:{} ({} bytes, backup={bp})",
                    cfg.name,
                    path,
                    content.len()
                )),
                None => Ok(format!(
                    "OK {tag} {}:{} ({} bytes)",
                    cfg.name,
                    path,
                    content.len()
                )),
            }
        }

        "patch" => {
            let path = req_str(args, "path")?;
            let old_text = args
                .get("old_text")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("缺少必填参数: old_text"))?;
            let new_text = args
                .get("new_text")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("缺少必填参数: new_text"))?;
            let replace_all = args
                .get("replace_all")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let backup = args.get("backup").and_then(|v| v.as_bool()).unwrap_or(true);

            let original = if sudo {
                let inner = format!("cat {}", shell_quote(&path));
                let (stdout, stderr, code) =
                    run_sudo_cmd(rt, &sid, secret.as_deref(), &inner, 20, 2 * 1024 * 1024).await?;
                if code.unwrap_or(1) != 0 {
                    return Err(anyhow!("sudo 读取原文件失败: {}", stderr.trim()));
                }
                stdout
            } else {
                rt.sessions.sftp_read_text(&sid, &path).await?
            };
            let (updated, count) = apply_text_patch(&original, old_text, new_text, replace_all)?;

            let backup_path = write_remote_text_maybe_sudo(
                rt,
                &sid,
                secret.as_deref(),
                &path,
                &updated,
                sudo,
                backup,
            )
            .await?;
            let tag = if sudo { "patch(sudo)" } else { "patch" };
            match backup_path {
                Some(bp) => Ok(format!(
                    "OK {tag} {}:{} (replaced={count}, backup={bp})",
                    cfg.name, path
                )),
                None => Ok(format!("OK {tag} {}:{} (replaced={count})", cfg.name, path)),
            }
        }

        "restore" => {
            let path = req_str(args, "path")?;
            let backup_path = match args
                .get("backup_path")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(bp) => bp.to_string(),
                None => {
                    let find_cmd = format!(
                        "ls -1t {}.rustshell.bak.* 2>/dev/null | head -n 1",
                        shell_quote(&path)
                    );
                    let (stdout, _, _) = if sudo {
                        run_sudo_cmd(rt, &sid, secret.as_deref(), &find_cmd, 10, 4096).await?
                    } else {
                        let (o, e, c, _) = rt
                            .sessions
                            .exec_with_timeout(&sid, &find_cmd, 10, 4096)
                            .await?;
                        (o, e, c)
                    };
                    let latest = stdout.trim().to_string();
                    if latest.is_empty() {
                        return Err(anyhow!("未找到 `{path}` 的自动备份文件"));
                    }
                    latest
                }
            };
            let restore_cmd = format!(
                "cp -p {} {}",
                shell_quote(&backup_path),
                shell_quote(&path)
            );
            let (_, stderr, code) = if sudo {
                run_sudo_cmd(rt, &sid, secret.as_deref(), &restore_cmd, 15, 4096).await?
            } else {
                let (o, e, c, _) = rt
                    .sessions
                    .exec_with_timeout(&sid, &restore_cmd, 15, 4096)
                    .await?;
                (o, e, c)
            };
            if code.unwrap_or(1) != 0 {
                return Err(anyhow!("回滚失败: {}", stderr.trim()));
            }
            Ok(format!("OK restore {}:{} <- {backup_path}", cfg.name, path))
        }

        "upload" => {
            let local_path = req_str(args, "local_path")?;
            let remote_path = req_str(args, "path")?;
            let lp = Path::new(&local_path);
            if !lp.exists() {
                return Err(anyhow!("本地路径不存在: {local_path}"));
            }
            if lp.is_dir() {
                let mut excludes: Vec<String> = DEFAULT_UPLOAD_EXCLUDES
                    .iter()
                    .map(|s| s.to_string())
                    .collect();
                if let Some(extra) = args.get("exclude").and_then(|v| v.as_array()) {
                    for item in extra {
                        if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                            excludes.push(s.to_string());
                        }
                    }
                }
                let (bytes, included, skipped) = rt
                    .sessions
                    .sftp_pack_upload_filtered(&sid, &local_path, &remote_path, &excludes)
                    .await?;
                Ok(format!(
                    "OK pack_upload {local_path} -> {}:{} ({} compressed, {included} files, {skipped} excluded)",
                    cfg.name,
                    remote_path,
                    format_bytes(bytes)
                ))
            } else {
                let bytes = rt
                    .sessions
                    .sftp_upload(&sid, &local_path, &remote_path, |_| {})
                    .await?;
                Ok(format!(
                    "OK upload {local_path} -> {}:{} ({})",
                    cfg.name,
                    remote_path,
                    format_bytes(bytes)
                ))
            }
        }

        "mkdir" => {
            let path = req_str(args, "path")?;
            rt.sessions.sftp_mkdir(&sid, &path).await?;
            Ok(format!("OK mkdir {}:{}", cfg.name, path))
        }

        "rm" => {
            let path = req_str(args, "path")?;
            let trimmed = path.trim();
            if trimmed == "/" || trimmed == "/*" || trimmed == "." || trimmed == ".." {
                return Err(anyhow!("安全策略禁止删除根目录或相对当前目录: {trimmed}"));
            }
            rt.sessions.sftp_fast_delete(&sid, trimmed).await?;
            Ok(format!("OK rm {}:{}", cfg.name, trimmed))
        }

        "chmod" => {
            let path = req_str(args, "path")?;
            let mode = req_str(args, "mode")?;
            let recursive = args
                .get("recursive")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            rt.sessions.sftp_chmod(&sid, &path, &mode, recursive).await?;
            Ok(format!(
                "OK chmod {mode}{} {}:{}",
                if recursive { " -R" } else { "" },
                cfg.name,
                path
            ))
        }

        other => Err(anyhow!("不支持的 file action: {other}")),
    }
}

async fn create_remote_backup(
    rt: &McpRuntime,
    sid: &str,
    path: &str,
) -> Result<Option<String>> {
    let ts = now_ms() / 1000;
    let backup_path = format!("{path}.rustshell.bak.{ts}");
    let cmd = format!(
        "if [ -f {} ]; then cp -p {} {} && echo BACKED_UP; fi",
        shell_quote(path),
        shell_quote(path),
        shell_quote(&backup_path)
    );
    let (stdout, stderr, code, _) = rt.sessions.exec_with_timeout(sid, &cmd, 10, 4096).await?;
    if code.unwrap_or(1) != 0 {
        return Err(anyhow!("创建备份失败: {}", stderr.trim()));
    }
    if stdout.contains("BACKED_UP") {
        Ok(Some(backup_path))
    } else {
        Ok(None)
    }
}

fn apply_text_patch(
    original: &str,
    old_text: &str,
    new_text: &str,
    replace_all: bool,
) -> Result<(String, usize)> {
    let matches = original.matches(old_text).count();
    if matches == 0 {
        return Err(anyhow!("未找到匹配的 old_text，请先用 file(action:'read') 确认原文"));
    }
    if !replace_all && matches > 1 {
        return Err(anyhow!(
            "old_text 匹配到 {matches} 处；请提供更多上下文使其唯一，或设置 replace_all=true"
        ));
    }
    let updated = if replace_all {
        original.replace(old_text, new_text)
    } else {
        original.replacen(old_text, new_text, 1)
    };
    Ok((updated, if replace_all { matches } else { 1 }))
}

// ============================================================================
// 4. service 工具：docker / compose / systemd / cron
// ============================================================================

async fn handle_service(rt: &McpRuntime, args: &Value) -> Result<String> {
    let kind = req_str(args, "kind")?;
    let action = req_str(args, "action")?;
    let host_arg = args.get("host").and_then(|v| v.as_str());
    let (cfg, sid) = resolve_host_session(rt, host_arg).await?;

    let grep = args
        .get("grep")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let state_filter = args
        .get("state")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    match (kind.as_str(), action.as_str()) {
        ("docker", "list") => {
            let res = rt.sessions.ops_docker_list(&sid).await?;
            if !res.available {
                return Ok(format!(
                    "# Docker {}: unavailable ({})",
                    cfg.name,
                    res.message.unwrap_or_default()
                ));
            }
            let filtered: Vec<_> = res
                .containers
                .iter()
                .filter(|c| {
                    state_filter
                        .as_ref()
                        .map(|sf| c.state.to_lowercase().contains(sf))
                        .unwrap_or(true)
                })
                .filter(|c| {
                    grep.as_ref()
                        .map(|kw| {
                            c.name.to_lowercase().contains(kw)
                                || c.image.to_lowercase().contains(kw)
                                || c.compose_project.to_lowercase().contains(kw)
                        })
                        .unwrap_or(true)
                })
                .collect();

            let mut out = format!(
                "# Docker {} ({}/{} containers)\nNAME | STATE | IMAGE | PORTS | IP\n",
                cfg.name,
                filtered.len(),
                res.containers.len()
            );
            for c in filtered {
                let ports = if c.ports.is_empty() { "-" } else { &c.ports };
                let ip = if c.ip.is_empty() { "-" } else { &c.ip };
                out.push_str(&format!(
                    "{} | {} ({}) | {} | {} | {}\n",
                    c.name, c.state, c.status, c.image, ports, ip
                ));
            }
            Ok(out.trim_end().to_string())
        }

        ("docker", "logs") => {
            let target = req_str(args, "target")?;
            let tail = args
                .get("tail")
                .and_then(|v| v.as_u64())
                .unwrap_or(80)
                .clamp(1, 500);
            let since_flag = args
                .get("since")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| format!(" --since {}", shell_quote(s)))
                .unwrap_or_default();
            let cmd = format!(
                "docker logs --tail {tail}{since_flag} {} 2>&1",
                shell_quote(&target)
            );
            let (stdout, _, _, _) = rt
                .sessions
                .exec_with_timeout(&sid, &cmd, 20, 64 * 1024)
                .await?;
            let cleaned = process_logs(&stdout, grep.as_deref(), 8000);
            Ok(format!("# DockerLogs {}:{} (tail={tail})\n{cleaned}", cfg.name, target))
        }

        ("docker", "inspect") => {
            let target = req_str(args, "target")?;
            let raw = rt.sessions.docker_inspect(&sid, &target).await?;
            Ok(format_compact_docker_inspect(&cfg.name, &target, &raw))
        }

        ("docker", act @ ("start" | "stop" | "restart")) => {
            let target = req_str(args, "target")?;
            rt.sessions.ops_docker_action(&sid, &target, act).await?;
            Ok(format!("OK docker {act} {}:{}", cfg.name, target))
        }

        ("compose", "list") => {
            let res = rt.sessions.docker_list_compose(&sid).await?;
            if !res.available {
                return Ok(format!(
                    "# Compose {}: unavailable ({})",
                    cfg.name,
                    res.message.unwrap_or_default()
                ));
            }
            let mut out = format!("# Compose {} ({} projects)\nNAME | STATUS | CONFIG\n", cfg.name, res.projects.len());
            for p in res.projects {
                if let Some(ref kw) = grep {
                    if !p.name.to_lowercase().contains(kw)
                        && !p.config_files.to_lowercase().contains(kw)
                    {
                        continue;
                    }
                }
                out.push_str(&format!("{} | {} | {}\n", p.name, p.status, p.config_files));
            }
            Ok(out.trim_end().to_string())
        }

        ("compose", act @ ("up" | "down" | "restart" | "pull")) => {
            let target = req_str(args, "target")?;
            let out = rt
                .sessions
                .docker_compose_action(&sid, &target, act)
                .await?;
            let cleaned = truncate_head_tail(&strip_ansi(out.trim()), 4000);
            Ok(format!("OK compose {act} {}:{} \n{cleaned}", cfg.name, target))
        }

        ("systemd", "list") => {
            let res = rt.sessions.ops_systemd_list(&sid).await?;
            if !res.available {
                return Ok(format!(
                    "# Systemd {}: unavailable ({})",
                    cfg.name,
                    res.message.unwrap_or_default()
                ));
            }
            let mut filtered: Vec<_> = res
                .units
                .iter()
                .filter(|s| {
                    state_filter
                        .as_ref()
                        .map(|sf| {
                            s.active.to_lowercase().contains(sf)
                                || s.sub.to_lowercase().contains(sf)
                        })
                        .unwrap_or(true)
                })
                .filter(|s| {
                    grep.as_ref()
                        .map(|kw| {
                            s.unit.to_lowercase().contains(kw)
                                || s.description.to_lowercase().contains(kw)
                        })
                        .unwrap_or(true)
                })
                .collect();

            // 无过滤时优先展示 failed + active，且最多返回 60 条，避免 200+ 系统服务撑爆上下文
            filtered.sort_by_key(|s| match s.active.as_str() {
                "failed" => 0,
                "active" => 1,
                _ => 2,
            });
            let total_matched = filtered.len();
            let limit = 60usize;
            let mut out = format!(
                "# Systemd {} ({total_matched}/{} units)\nUNIT | ACTIVE | SUB | DESC\n",
                cfg.name,
                res.units.len()
            );
            for s in filtered.into_iter().take(limit) {
                out.push_str(&format!(
                    "{} | {} | {} | {}\n",
                    s.unit, s.active, s.sub, s.description
                ));
            }
            if total_matched > limit {
                out.push_str(&format!(
                    "...({} more omitted; pass grep or state='failed'/'active')\n",
                    total_matched - limit
                ));
            }
            Ok(out.trim_end().to_string())
        }

        ("systemd", "logs") => {
            let target = req_str(args, "target")?;
            let tail = args
                .get("tail")
                .and_then(|v| v.as_u64())
                .unwrap_or(80)
                .clamp(1, 500);
            let since_flag = args
                .get("since")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| format!(" --since {}", shell_quote(s)))
                .unwrap_or_default();
            let cmd = format!(
                "journalctl -u {} -n {tail}{since_flag} --no-pager 2>&1",
                shell_quote(&target)
            );
            let (stdout, _, _, _) = rt
                .sessions
                .exec_with_timeout(&sid, &cmd, 20, 64 * 1024)
                .await?;
            let cleaned = process_logs(&stdout, grep.as_deref(), 8000);
            Ok(format!(
                "# SystemdLogs {}:{} (tail={tail})\n{cleaned}",
                cfg.name, target
            ))
        }

        ("systemd", "inspect") => {
            let target = req_str(args, "target")?;
            let q = shell_quote(&target);
            let cmd = format!(
                "systemctl show {q} --property=Id,LoadState,ActiveState,SubState,FragmentPath,ExecStart,MainPID,MemoryCurrent,NRestarts --no-pager 2>/dev/null; echo '---'; systemctl status {q} --no-pager -n 10 2>&1"
            );
            let (stdout, _, _, _) = rt
                .sessions
                .exec_with_timeout(&sid, &cmd, 15, 32 * 1024)
                .await?;
            let cleaned = truncate_head_tail(&strip_ansi(stdout.trim()), 4000);
            Ok(format!("# SystemdInspect {}:{target}\n{cleaned}", cfg.name))
        }

        ("systemd", act @ ("start" | "stop" | "restart" | "reload")) => {
            let target = req_str(args, "target")?;
            rt.sessions.ops_systemd_action(&sid, &target, act).await?;
            Ok(format!("OK systemd {act} {}:{}", cfg.name, target))
        }

        ("cron", "list") => {
            let res = rt.sessions.ops_cron_list(&sid).await?;
            if !res.available {
                return Ok(format!(
                    "# Cron {}: unavailable ({})",
                    cfg.name,
                    res.message.unwrap_or_default()
                ));
            }
            if res.jobs.is_empty() {
                return Ok(format!("# Cron {} (0 jobs)", cfg.name));
            }
            let mut out = format!("# Cron {} ({} jobs)\nSTATUS | SCHEDULE | COMMAND\n", cfg.name, res.jobs.len());
            for j in res.jobs {
                out.push_str(&format!(
                    "{} | {} | {}\n",
                    if j.enabled { "on" } else { "off" },
                    j.schedule,
                    j.command
                ));
            }
            Ok(out.trim_end().to_string())
        }

        ("cron", "save") => {
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("缺少必填参数: content"))?;
            rt.sessions.ops_cron_save(&sid, content).await?;
            Ok(format!("OK cron save {} ({} bytes)", cfg.name, content.len()))
        }

        (k, a) => Err(anyhow!("不支持的 service 操作组合: kind={k}, action={a}")),
    }
}

// ============================================================================
// 紧凑格式化、ANSI 清理、日志去重与智能截断工具函数
// ============================================================================

fn req_str(args: &Value, k: &str) -> Result<String> {
    args.get(k)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("缺少必填参数: {k}"))
}

fn format_kb(kb: u64) -> String {
    if kb < 1024 {
        return format!("{kb}K");
    }
    let mb = kb as f64 / 1024.0;
    if mb < 1024.0 {
        return format!("{mb:.1}M");
    }
    format!("{:.1}G", mb / 1024.0)
}

fn format_bytes(b: u64) -> String {
    if b < 1024 {
        return format!("{b}B");
    }
    let kb = b as f64 / 1024.0;
    if kb < 1024.0 {
        return format!("{kb:.1}K");
    }
    let mb = kb / 1024.0;
    if mb < 1024.0 {
        return format!("{mb:.1}M");
    }
    format!("{:.1}G", mb / 1024.0)
}

fn format_uptime(secs: u64) -> String {
    let d = secs / 86400;
    if d > 0 {
        return format!("{d}d{}h", (secs % 86400) / 3600);
    }
    let h = secs / 3600;
    if h > 0 {
        return format!("{h}h{}m", (secs % 3600) / 60);
    }
    format!("{}m", secs / 60)
}

/// 剥离终端 ANSI 转义色码，减少无意义 Token
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if let Some(&next) = chars.peek() {
                if next == '[' {
                    chars.next();
                    while let Some(ch) = chars.next() {
                        if ('@'..='~').contains(&ch) {
                            break;
                        }
                    }
                    continue;
                } else if next == ']' {
                    chars.next();
                    while let Some(ch) = chars.next() {
                        if ch == '\x07' {
                            break;
                        }
                        if ch == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                    continue;
                }
            }
        }
        out.push(c);
    }
    out
}

/// 头尾智能截断（保留 40% 头部 + 60% 尾部，确保末尾报错不丢失）
pub fn truncate_head_tail(text: &str, max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.to_string();
    }
    let head_len = (max_chars * 2) / 5;
    let tail_len = max_chars.saturating_sub(head_len + 40);
    let omitted = chars.len().saturating_sub(head_len + tail_len);
    let head: String = chars[..head_len].iter().collect();
    let tail: String = chars[chars.len() - tail_len..].iter().collect();
    format!("{head}\n...[truncated {omitted} chars]...\n{tail}")
}

/// 日志处理：去 ANSI -> grep 过滤 -> 连续重复行折叠 -> 头尾截断
pub fn process_logs(raw: &str, grep: Option<&str>, max_chars: usize) -> String {
    let clean = strip_ansi(raw);
    let mut collapsed: Vec<String> = Vec::new();
    let mut last_line: Option<String> = None;
    let mut repeat_count: usize = 0;

    let flush = |collapsed: &mut Vec<String>, last: &mut Option<String>, count: &mut usize| {
        if let Some(line) = last.take() {
            if *count > 1 {
                collapsed.push(format!("{line}  [repeated x{}]", *count));
            } else {
                collapsed.push(line);
            }
            *count = 0;
        }
    };

    for line in clean.lines() {
        if let Some(kw) = grep {
            if !line.to_lowercase().contains(kw) {
                continue;
            }
        }
        if last_line.as_deref() == Some(line) {
            repeat_count += 1;
        } else {
            flush(&mut collapsed, &mut last_line, &mut repeat_count);
            last_line = Some(line.to_string());
            repeat_count = 1;
        }
    }
    flush(&mut collapsed, &mut last_line, &mut repeat_count);

    if collapsed.is_empty() {
        return "(no matching logs)".to_string();
    }
    truncate_head_tail(&collapsed.join("\n"), max_chars)
}

fn format_exec_output(
    host_name: &str,
    exit_code: Option<u32>,
    stdout: &str,
    stderr: &str,
    truncated: bool,
    max_chars: usize,
) -> String {
    let code_str = exit_code
        .map(|c| c.to_string())
        .unwrap_or_else(|| "?".to_string());
    let mut out = format!(
        "=== {host_name} (exit={code_str}{}) ===\n",
        if truncated { ", truncated" } else { "" }
    );
    let clean_out = strip_ansi(stdout.trim_end());
    let clean_err = strip_ansi(stderr.trim_end());
    if !clean_out.is_empty() {
        out.push_str(&truncate_head_tail(&clean_out, max_chars));
        out.push('\n');
    }
    if !clean_err.is_empty() {
        out.push_str("[stderr]\n");
        out.push_str(&truncate_head_tail(&clean_err, max_chars / 2));
        out.push('\n');
    }
    if clean_out.is_empty() && clean_err.is_empty() {
        out.push_str("(empty output)\n");
    }
    out.trim_end().to_string()
}

fn format_inspect_report(
    cfg: &HostConfig,
    m: &finalshell_ssh::ServerMetrics,
    extra_raw: &str,
) -> String {
    // 解析额外诊断段落
    let mut failed_svcs: Vec<String> = Vec::new();
    let mut docker_running = 0usize;
    let mut docker_exited: Vec<String> = Vec::new();

    let mut section = "";
    for line in extra_raw.lines() {
        let t = line.trim();
        if t == "===FAILED_SVC===" {
            section = "FAILED_SVC";
            continue;
        } else if t == "===DOCKER_SUM===" {
            section = "DOCKER_SUM";
            continue;
        }
        if t.is_empty() {
            continue;
        }
        match section {
            "FAILED_SVC" => failed_svcs.push(t.to_string()),
            "DOCKER_SUM" => {
                if let Some((st, name)) = t.split_once('\t') {
                    if st.eq_ignore_ascii_case("running") {
                        docker_running += 1;
                    } else {
                        docker_exited.push(format!("{name}({st})"));
                    }
                }
            }
            _ => {}
        }
    }

    let mem_pct = if m.mem_total_kb > 0 {
        (m.mem_used_kb * 100) / m.mem_total_kb
    } else {
        0
    };
    let swap_pct = if m.swap_total_kb > 0 {
        (m.swap_used_kb * 100) / m.swap_total_kb
    } else {
        0
    };

    // 自动汇总健康告警
    let mut alerts: Vec<String> = Vec::new();
    if m.cpu_percent >= 85.0 {
        alerts.push(format!("high_cpu={:.0}%", m.cpu_percent));
    }
    if m.cpu_iowait_percent >= 20.0 {
        alerts.push(format!("high_iowait={:.0}%", m.cpu_iowait_percent));
    }
    if m.cpu_steal_percent >= 15.0 {
        alerts.push(format!("high_steal={:.0}%", m.cpu_steal_percent));
    }
    if m.cpu_cores > 0 && m.load_avg[0] > (m.cpu_cores as f32) * 1.5 {
        alerts.push(format!("high_load={:.2}/{}c", m.load_avg[0], m.cpu_cores));
    }
    if mem_pct >= 85 {
        alerts.push(format!("high_mem={mem_pct}%"));
    }
    if m.tcp.close_wait >= 20 {
        alerts.push(format!("close_wait={}", m.tcp.close_wait));
    }
    if !failed_svcs.is_empty() {
        alerts.push(format!("failed_systemd={}", failed_svcs.join(",")));
    }
    if !docker_exited.is_empty() {
        alerts.push(format!(
            "stopped_containers={}",
            docker_exited.iter().take(5).cloned().collect::<Vec<_>>().join(",")
        ));
    }

    // 过滤噪音挂载点并生成紧凑磁盘行
    let mut disk_parts = Vec::new();
    for d in &m.disks {
        if d.mount.starts_with("/snap")
            || d.mount.starts_with("/run")
            || d.mount.starts_with("/dev")
            || d.mount.starts_with("/sys")
            || d.mount.starts_with("/proc")
        {
            continue;
        }
        let used = d.total_kb.saturating_sub(d.avail_kb);
        let pct = if d.total_kb > 0 {
            (used * 100) / d.total_kb
        } else {
            0
        };
        if pct >= 85 {
            alerts.push(format!("disk:{}={pct}%", d.mount));
        }
        if let Some(ip) = d.inode_percent {
            if ip >= 85 {
                alerts.push(format!("inode:{}={ip}%", d.mount));
            }
            disk_parts.push(format!(
                "{}={}/{}({}%,i{}%)",
                d.mount,
                format_kb(used),
                format_kb(d.total_kb),
                pct,
                ip
            ));
        } else {
            disk_parts.push(format!(
                "{}={}/{}({}%)",
                d.mount,
                format_kb(used),
                format_kb(d.total_kb),
                pct
            ));
        }
    }

    let net_str = m
        .interfaces
        .iter()
        .take(3)
        .map(|i| {
            format!(
                "{} ↑{}/s ↓{}/s",
                i.name,
                format_bytes(i.tx_bytes_per_sec),
                format_bytes(i.rx_bytes_per_sec)
            )
        })
        .collect::<Vec<_>>()
        .join(", ");

    let ports_str = m
        .listening_ports
        .iter()
        .take(16)
        .map(|p| {
            let scope = if p.bind == "0.0.0.0" {
                "all"
            } else if p.bind == "127.0.0.1" {
                "local"
            } else {
                &p.bind
            };
            format!("{}({}:{})", p.port, p.process, scope)
        })
        .collect::<Vec<_>>()
        .join(" ");

    let top_procs = m
        .processes
        .iter()
        .take(5)
        .map(|p| format!("  {:.1}% {} {}", p.cpu_percent, format_kb(p.rss_kb), p.command))
        .collect::<Vec<_>>()
        .join("\n");

    let mut out = format!(
        "# Inspect: {} ({}) | RTT {}ms | Up {}\n",
        cfg.name,
        cfg.host,
        m.rtt_ms,
        format_uptime(m.uptime_secs)
    );
    out.push_str(&format!(
        "ALERTS: {}\n",
        if alerts.is_empty() {
            "none".to_string()
        } else {
            alerts.join("; ")
        }
    ));
    if let Some(notes) = cfg.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        out.push_str("ARCHIVE:\n");
        for line in notes.lines().take(20) {
            out.push_str(&format!("  {line}\n"));
        }
    }
    out.push_str(&format!(
        "CPU: {:.1}% (usr {:.1} sys {:.1} io {:.1} st {:.1}, {}c) | Load: {:.2}, {:.2}, {:.2}\n",
        m.cpu_percent,
        m.cpu_user_percent,
        m.cpu_sys_percent,
        m.cpu_iowait_percent,
        m.cpu_steal_percent,
        m.cpu_cores,
        m.load_avg[0],
        m.load_avg[1],
        m.load_avg[2]
    ));
    out.push_str(&format!(
        "MEM: {}/{} ({mem_pct}%, cache {}) | SWAP: {}/{} ({swap_pct}%)\n",
        format_kb(m.mem_used_kb),
        format_kb(m.mem_total_kb),
        format_kb(m.mem_cache_kb),
        format_kb(m.swap_used_kb),
        format_kb(m.swap_total_kb)
    ));
    if !disk_parts.is_empty() {
        out.push_str(&format!(
            "DISKS: {} | IO R {}/s W {}/s\n",
            disk_parts.join(" "),
            format_bytes(m.disk_read_bytes_per_sec),
            format_bytes(m.disk_write_bytes_per_sec)
        ));
    }
    if !net_str.is_empty() {
        out.push_str(&format!("NET: {net_str}\n"));
    }
    out.push_str(&format!(
        "TCP: estab={} tw={} listen={} cw={}\n",
        m.tcp.established, m.tcp.time_wait, m.tcp.listen, m.tcp.close_wait
    ));
    if !ports_str.is_empty() {
        out.push_str(&format!("PORTS: {ports_str}\n"));
    }
    if !top_procs.is_empty() {
        out.push_str(&format!("TOP_PROC:\n{top_procs}\n"));
    }
    out.push_str(&format!(
        "DOCKER: {} running, {} stopped | SYSTEMD: {} failed",
        docker_running,
        docker_exited.len(),
        failed_svcs.len()
    ));
    out
}

/// 将冗长的 docker inspect JSON（常达 10KB+）压缩为 10 行核心运维信息
fn format_compact_docker_inspect(host_name: &str, target: &str, raw_json: &str) -> String {
    let parsed: Result<Value, _> = serde_json::from_str(raw_json);
    let Ok(val) = parsed else {
        return truncate_head_tail(raw_json, 4000);
    };
    let obj = val.as_array().and_then(|a| a.first()).unwrap_or(&val);

    let name = obj["Name"]
        .as_str()
        .unwrap_or(target)
        .trim_start_matches('/');
    let image = obj["Config"]["Image"].as_str().unwrap_or("-");
    let status = obj["State"]["Status"].as_str().unwrap_or("-");
    let exit_code = obj["State"]["ExitCode"].as_i64().unwrap_or(0);
    let oom = obj["State"]["OOMKilled"].as_bool().unwrap_or(false);
    let restarts = obj["RestartCount"].as_i64().unwrap_or(0);
    let restart_policy = obj["HostConfig"]["RestartPolicy"]["Name"]
        .as_str()
        .unwrap_or("-");

    let mounts = obj["Mounts"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .map(|m| {
                    format!(
                        "{}:{}({})",
                        m["Source"].as_str().unwrap_or(""),
                        m["Destination"].as_str().unwrap_or(""),
                        if m["RW"].as_bool().unwrap_or(true) {
                            "rw"
                        } else {
                            "ro"
                        }
                    )
                })
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();

    let nets = obj["NetworkSettings"]["Networks"]
        .as_object()
        .map(|map| {
            map.iter()
                .map(|(k, v)| format!("{k}={}", v["IPAddress"].as_str().unwrap_or("-")))
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();

    let env_keys = obj["Config"]["Env"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|e| e.as_str())
                .map(|s| s.split('=').next().unwrap_or(s))
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();

    format!(
        "# DockerInspect {host_name}:{name}\nImage: {image}\nState: {status} (exit={exit_code}, oom={oom}, restarts={restarts}, policy={restart_policy})\nNetworks: {}\nMounts: {}\nEnvKeys: {}",
        if nets.is_empty() { "-" } else { &nets },
        if mounts.is_empty() { "-" } else { &mounts },
        if env_keys.is_empty() { "-" } else { &env_keys },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_tool_list_is_compact_four_tools() {
        let full = build_tool_list(&McpPermissions::full());
        assert_eq!(full.len(), 4);
        let names: Vec<&str> = full
            .iter()
            .filter_map(|t| t.get("name").and_then(|v| v.as_str()))
            .collect();
        assert_eq!(names, vec!["server", "exec", "file", "service"]);

        let ro = build_tool_list(&McpPermissions::readonly());
        let ro_names: Vec<&str> = ro
            .iter()
            .filter_map(|t| t.get("name").and_then(|v| v.as_str()))
            .collect();
        assert_eq!(ro_names, vec!["server", "file", "service"]);
    }

    #[test]
    fn test_strip_ansi_and_process_logs_dedup() {
        let raw = "\x1b[31mERROR\x1b[0m timeout\n\x1b[31mERROR\x1b[0m timeout\n\x1b[31mERROR\x1b[0m timeout\nINFO ok\n";
        let out = process_logs(raw, Some("error"), 1000);
        assert_eq!(out, "ERROR timeout  [repeated x3]");
    }

    #[test]
    fn test_truncate_head_tail_preserves_end() {
        let s = format!("{}MIDDLE{}TAIL_ERR", "A".repeat(200), "B".repeat(500));
        let t = truncate_head_tail(&s, 200);
        assert!(t.contains("truncated"));
        assert!(t.ends_with("TAIL_ERR"));
    }

    #[test]
    fn test_apply_text_patch() {
        let src = "server {\n  listen 80;\n  proxy_pass http://127.0.0.1:3000;\n}\n";
        let (out, cnt) = apply_text_patch(src, "listen 80;", "listen 8080;", false).unwrap();
        assert_eq!(cnt, 1);
        assert!(out.contains("listen 8080;"));
        assert!(apply_text_patch(src, "not_found", "x", false).is_err());
    }

    #[test]
    fn test_transport_error_detection_and_excludes() {
        assert!(is_transport_error("Broken pipe (os error 32)"));
        assert!(is_transport_error("SSH channel closed unexpectedly"));
        assert!(!is_transport_error("Permission denied"));
        assert!(DEFAULT_UPLOAD_EXCLUDES.contains(&"node_modules"));
        assert!(DEFAULT_UPLOAD_EXCLUDES.contains(&".git"));
    }
}
