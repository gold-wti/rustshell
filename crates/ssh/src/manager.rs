use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use dashmap::DashMap;
use finalshell_core::{AuthType, Database, HostConfig};
use finalshell_transport::connect_stream;
use russh::client;
use russh_sftp::client::SftpSession;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, Mutex, OnceCell};
use uuid::Uuid;

use crate::docker::{
    self, DockerComposeListResult, DockerContainerStat, DockerImage, DockerListResult,
    DockerNetwork, DockerOverview, DockerRunInput, DockerVolume,
};
use crate::monitor::{
    self, MonitorState, ServerMetrics, SystemInfo, COLLECT_METRICS_CMD, COLLECT_SYSINFO_CMD,
};
use crate::ops::{self, CrontabResult, SystemdListResult};
use crate::sftp::{self, SftpDirListing, TransferProgress};

pub type SessionId = String;

/// 本地随机端口到远程内网目标地址的 SSH 转发隧道（Drop 时自动停止监听）
pub struct LocalTunnel {
    pub local_port: u16,
    _shutdown_tx: Option<oneshot::Sender<()>>,
}

impl Drop for LocalTunnel {
    fn drop(&mut self) {
        if let Some(tx) = self._shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

/// 客户端 SSH 回调（TOFU 服务器指纹校验 + 记录协商后的抗量子密钥交换算法）
pub struct ClientHandler {
    host: String,
    port: u16,
    db: Arc<Database>,
    fingerprint_err: Arc<std::sync::Mutex<Option<String>>>,
    negotiated_kex: Arc<std::sync::Mutex<Option<String>>>,
}

pub fn is_post_quantum_kex(kex: &str) -> bool {
    let lower = kex.to_ascii_lowercase();
    lower.contains("mlkem") || lower.contains("sntrup")
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let fp = match server_public_key {
            russh::keys::PublicKeyOrCertificate::PublicKey { key, .. } => {
                key.fingerprint(russh::keys::HashAlg::Sha256).to_string()
            }
            russh::keys::PublicKeyOrCertificate::Certificate(cert) => cert
                .public_key()
                .fingerprint(russh::keys::HashAlg::Sha256)
                .to_string(),
        };
        match self.db.verify_or_trust_host_key(&self.host, self.port, &fp) {
            Ok(()) => Ok(true),
            Err(e) => {
                *self.fingerprint_err.lock().unwrap() = Some(e.to_string());
                Ok(false)
            }
        }
    }

    async fn kex_done(
        &mut self,
        _shared_secret: Option<&[u8]>,
        names: &russh::Names,
        _session: &mut client::Session,
    ) -> std::result::Result<(), Self::Error> {
        *self.negotiated_kex.lock().unwrap() = Some(names.kex.as_ref().to_string());
        Ok(())
    }
}

fn default_ssh_config() -> Arc<client::Config> {
    let mut cfg = client::Config::default();
    cfg.keepalive_interval = Some(Duration::from_secs(30));
    cfg.keepalive_max = 3;
    // 显式将 NIST FIPS 203 ML-KEM 混合抗量子算法与 OpenSSH sntrup 排在密钥交换最前，自动向后兼容经典算法
    let mut preferred = russh::Preferred::default();
    preferred.kex = std::borrow::Cow::Owned(vec![
        russh::kex::MLKEM768X25519_SHA256,
        russh::kex::MLKEM768NISTP256_SHA256,
        russh::kex::MLKEM1024NISTP384_SHA384,
        russh::kex::SNTRUP761X25519_SHA512,
        russh::kex::CURVE25519,
        russh::kex::CURVE25519_PRE_RFC_8731,
        russh::kex::ECDH_SHA2_NISTP256,
        russh::kex::ECDH_SHA2_NISTP384,
        russh::kex::ECDH_SHA2_NISTP521,
        russh::kex::DH_G16_SHA512,
        russh::kex::DH_G14_SHA256,
        russh::kex::DH_GEX_SHA256,
    ]);
    cfg.preferred = preferred;
    Arc::new(cfg)
}

pub enum PtyCommand {
    Write(Vec<u8>),
    Resize { cols: u32, rows: u32 },
    Close,
}

pub struct SshSessionHandle {
    pub id: SessionId,
    pub host_id: String,
    pub pty_tx: mpsc::Sender<PtyCommand>,
    /// 保留底层 Handle，供同一连接复用的 SFTP / Exec 监控通道使用
    pub handle: Arc<client::Handle<ClientHandler>>,
    /// 懒加载并复用的 SFTP 子系统会话
    sftp: OnceCell<Arc<SftpSession>>,
    /// 监控差值计算状态（CPU / 网卡速率）
    monitor_state: Mutex<MonitorState>,
    /// 本次连接协商后的密钥交换算法名称（如 mlkem768x25519-sha256）
    negotiated_kex: Arc<std::sync::Mutex<Option<String>>>,
}

impl SshSessionHandle {
    pub async fn get_or_open_sftp(&self) -> Result<Arc<SftpSession>> {
        let sftp = self
            .sftp
            .get_or_try_init(|| async {
                let channel = self.handle.channel_open_session().await?;
                channel.request_subsystem(true, "sftp").await?;
                let session = SftpSession::new(channel.into_stream()).await?;
                Ok::<Arc<SftpSession>, anyhow::Error>(Arc::new(session))
            })
            .await?;
        Ok(Arc::clone(sftp))
    }

    /// 复用当前 SSH 连接执行一次轻量命令并返回 stdout
    pub async fn exec_command(&self, cmd: &str) -> Result<String> {
        let mut channel = self.handle.channel_open_session().await?;
        channel.exec(true, cmd).await?;
        let mut out = Vec::new();
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::Data { data } => out.extend_from_slice(&data),
                russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                _ => {}
            }
        }
        Ok(String::from_utf8_lossy(&out).into_owned())
    }

    /// 执行命令并校验退出码，失败时返回 stderr 信息
    pub async fn exec_checked(&self, cmd: &str) -> Result<String> {
        let mut channel = self.handle.channel_open_session().await?;
        channel.exec(true, cmd).await?;
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut exit_status: Option<u32> = None;
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
                russh::ChannelMsg::ExtendedData { data, .. } => stderr.extend_from_slice(&data),
                russh::ChannelMsg::ExitStatus { exit_status: code } => exit_status = Some(code),
                russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                _ => {}
            }
        }
        if let Some(code) = exit_status {
            if code != 0 {
                let err = String::from_utf8_lossy(&stderr).trim().to_string();
                return Err(anyhow!(if err.is_empty() {
                    format!("command exited with status {code}")
                } else {
                    err
                }));
            }
        }
        Ok(String::from_utf8_lossy(&stdout).into_owned())
    }
}

pub struct SessionManager {
    db: Arc<Database>,
    sessions: DashMap<SessionId, Arc<SshSessionHandle>>,
    /// 活跃的实时日志流停止信号，避免关闭弹窗后远端残留进程
    log_streams: DashMap<String, mpsc::Sender<()>>,
}

impl SessionManager {
    pub fn new(db: Arc<Database>) -> Self {
        Self {
            db,
            sessions: DashMap::new(),
            log_streams: DashMap::new(),
        }
    }

    fn make_handler(
        &self,
        host: &HostConfig,
    ) -> (
        ClientHandler,
        Arc<std::sync::Mutex<Option<String>>>,
        Arc<std::sync::Mutex<Option<String>>>,
    ) {
        let fp_err = Arc::new(std::sync::Mutex::new(None));
        let negotiated_kex = Arc::new(std::sync::Mutex::new(None));
        let handler = ClientHandler {
            host: host.host.clone(),
            port: host.port,
            db: Arc::clone(&self.db),
            fingerprint_err: Arc::clone(&fp_err),
            negotiated_kex: Arc::clone(&negotiated_kex),
        };
        (handler, fp_err, negotiated_kex)
    }

    /// 建立 SSH 连接并打开 PTY 终端，终端输出通过回调实时推送给前端 Channel
    pub async fn connect_pty<F>(
        &self,
        host: &HostConfig,
        secret: Option<String>,
        cols: u32,
        rows: u32,
        on_output: F,
    ) -> Result<SessionId>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
    {
        let stream = connect_stream(&host.transport, &host.host, host.port).await?;
        let config = default_ssh_config();
        let (handler, fp_err, negotiated_kex) = self.make_handler(host);
        let mut handle = match client::connect_stream(config, stream, handler).await {
            Ok(h) => h,
            Err(e) => {
                if let Some(msg) = fp_err.lock().unwrap().take() {
                    return Err(anyhow!(msg));
                }
                return Err(e.into());
            }
        };

        let auth_ok = match host.auth_type {
            AuthType::Password => {
                let pwd = secret.ok_or_else(|| anyhow!("missing password"))?;
                handle
                    .authenticate_password(&host.username, pwd)
                    .await?
                    .success()
            }
            AuthType::Key => {
                let key_path = host
                    .key_path
                    .as_deref()
                    .ok_or_else(|| anyhow!("missing private key path"))?;
                let key = russh::keys::load_secret_key(key_path, secret.as_deref())?;
                handle
                    .authenticate_publickey(
                        &host.username,
                        russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key), None),
                    )
                    .await?
                    .success()
            }
        };

        if !auth_ok {
            return Err(anyhow!("SSH authentication failed for {}", host.username));
        }

        let mut channel = handle.channel_open_session().await?;
        channel
            .request_pty(false, "xterm-256color", cols, rows, 0, 0, &[])
            .await?;
        channel.request_shell(false).await?;

        let (pty_tx, mut pty_rx) = mpsc::channel::<PtyCommand>(256);
        let session_id = Uuid::new_v4().to_string();
        let handle_arc = Arc::new(handle);

        // 独立异步任务负责双向转发 PTY 数据
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    Some(cmd) = pty_rx.recv() => {
                        match cmd {
                            PtyCommand::Write(data) => {
                                if channel.data(&data[..]).await.is_err() {
                                    break;
                                }
                            }
                            PtyCommand::Resize { cols, rows } => {
                                let _ = channel.window_change(cols, rows, 0, 0).await;
                            }
                            PtyCommand::Close => {
                                let _ = channel.eof().await;
                                break;
                            }
                        }
                    }
                    msg = channel.wait() => {
                        match msg {
                            Some(russh::ChannelMsg::Data { data }) => {
                                on_output(data.to_vec());
                            }
                            Some(russh::ChannelMsg::ExtendedData { data, .. }) => {
                                on_output(data.to_vec());
                            }
                            Some(russh::ChannelMsg::Eof | russh::ChannelMsg::Close) | None => {
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
        });

        let session = Arc::new(SshSessionHandle {
            id: session_id.clone(),
            host_id: host.id.clone(),
            pty_tx,
            handle: handle_arc,
            sftp: OnceCell::new(),
            monitor_state: Mutex::new(MonitorState::default()),
            negotiated_kex,
        });
        self.sessions.insert(session_id.clone(), session);
        Ok(session_id)
    }

    pub async fn write(&self, session_id: &str, data: Vec<u8>) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;
        session.pty_tx.send(PtyCommand::Write(data)).await?;
        Ok(())
    }

    pub async fn resize(&self, session_id: &str, cols: u32, rows: u32) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;
        session
            .pty_tx
            .send(PtyCommand::Resize { cols, rows })
            .await?;
        Ok(())
    }

    pub async fn disconnect(&self, session_id: &str) -> Result<()> {
        if let Some((_, session)) = self.sessions.remove(session_id) {
            let _ = session.pty_tx.send(PtyCommand::Close).await;
            if let Some(sftp) = session.sftp.get() {
                let _ = sftp.close().await;
            }
            let _ = session
                .handle
                .disconnect(russh::Disconnect::ByApplication, "", "")
                .await;
        }
        Ok(())
    }

    /// 锁屏或退出时主动断开全部 SSH 会话、PTY、SFTP 与实时日志流
    pub async fn disconnect_all(&self) {
        let stream_ids: Vec<String> = self
            .log_streams
            .iter()
            .map(|e| e.key().clone())
            .collect();
        for sid in stream_ids {
            if let Some((_, tx)) = self.log_streams.remove(&sid) {
                let _ = tx.send(()).await;
            }
        }

        let session_ids: Vec<String> = self.sessions.iter().map(|e| e.key().clone()).collect();
        for id in session_ids {
            let _ = self.disconnect(&id).await;
        }
    }

    async fn get_sftp(&self, session_id: &str) -> Result<Arc<SftpSession>> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        session.get_or_open_sftp().await
    }

    pub async fn sftp_list_dir(&self, session_id: &str, path: &str) -> Result<SftpDirListing> {
        let sftp = self.get_sftp(session_id).await?;
        sftp::list_dir(&sftp, path).await
    }

    pub async fn sftp_upload<F>(
        &self,
        session_id: &str,
        local_path: &str,
        remote_path: &str,
        on_progress: F,
    ) -> Result<u64>
    where
        F: Fn(TransferProgress) + Send + Sync,
    {
        let sftp = self.get_sftp(session_id).await?;
        sftp::upload_file(&sftp, local_path, remote_path, on_progress).await
    }

    pub async fn sftp_download<F>(
        &self,
        session_id: &str,
        remote_path: &str,
        local_path: &str,
        on_progress: F,
    ) -> Result<u64>
    where
        F: Fn(TransferProgress) + Send + Sync,
    {
        let sftp = self.get_sftp(session_id).await?;
        sftp::download_file(&sftp, remote_path, local_path, on_progress).await
    }

    pub async fn sftp_mkdir(&self, session_id: &str, path: &str) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        sftp::mkdir(&sftp, path).await
    }

    pub async fn sftp_delete(&self, session_id: &str, path: &str, is_dir: bool) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        sftp::delete_entry(&sftp, path, is_dir).await
    }

    pub async fn sftp_rename(
        &self,
        session_id: &str,
        old_path: &str,
        new_path: &str,
    ) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        sftp::rename_entry(&sftp, old_path, new_path).await
    }

    pub async fn sftp_create_file(&self, session_id: &str, path: &str) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        sftp::create_empty_file(&sftp, path).await
    }

    pub async fn sftp_read_text(&self, session_id: &str, path: &str) -> Result<String> {
        let sftp = self.get_sftp(session_id).await?;
        sftp::read_text_file(&sftp, path).await
    }

    pub async fn sftp_write_text(
        &self,
        session_id: &str,
        path: &str,
        content: &str,
    ) -> Result<()> {
        let sftp = self.get_sftp(session_id).await?;
        sftp::write_text_file(&sftp, path, content).await
    }

    pub async fn sftp_chmod(
        &self,
        session_id: &str,
        path: &str,
        mode: &str,
        recursive: bool,
    ) -> Result<()> {
        if !mode.chars().all(|c| matches!(c, '0'..='7')) || mode.is_empty() || mode.len() > 4 {
            return Err(anyhow!("无效的权限数值: {mode}"));
        }
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let flag = if recursive { "-R " } else { "" };
        let cmd = format!("chmod {flag}{mode} {}", sftp::shell_quote(path));
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn sftp_fast_delete(&self, session_id: &str, path: &str) -> Result<()> {
        let trimmed = path.trim();
        if trimmed.is_empty() || trimmed == "/" || trimmed == "/*" {
            return Err(anyhow!("出于安全保护，禁止删除根目录"));
        }
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = format!("rm -rf -- {}", sftp::shell_quote(trimmed));
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    /// 打包上传：本地目录/文件流式 tar.gz 压缩并通过 SSH exec 管道直接在远端解压
    pub async fn sftp_pack_upload(
        &self,
        session_id: &str,
        local_path: &str,
        remote_dir: &str,
    ) -> Result<u64> {
        let (total, _, _) = self
            .sftp_pack_upload_filtered(session_id, local_path, remote_dir, &[])
            .await?;
        Ok(total)
    }

    /// 带排除列表的打包上传（如忽略 node_modules / .git / target），自动创建远端目录并解压
    pub async fn sftp_pack_upload_filtered(
        &self,
        session_id: &str,
        local_path: &str,
        remote_dir: &str,
        excludes: &[String],
    ) -> Result<(u64, usize, usize)> {
        let local = std::path::PathBuf::from(local_path);
        let excludes_owned: Vec<String> = excludes.to_vec();
        let (archive_bytes, included, skipped) =
            tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, usize, usize)> {
                let name = local
                    .file_name()
                    .ok_or_else(|| anyhow!("invalid local path"))?
                    .to_os_string();
                let encoder =
                    flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
                let mut builder = tar::Builder::new(encoder);
                let mut included = 0usize;
                let mut skipped = 0usize;
                if local.is_dir() {
                    append_dir_filtered(
                        &mut builder,
                        &local,
                        std::path::Path::new(&name),
                        &excludes_owned,
                        &mut included,
                        &mut skipped,
                    )?;
                } else {
                    builder.append_path_with_name(&local, &name)?;
                    included = 1;
                }
                let encoder = builder.into_inner()?;
                Ok((encoder.finish()?, included, skipped))
            })
            .await??;

        let total = archive_bytes.len() as u64;
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();

        let q_dir = sftp::shell_quote(remote_dir);
        let cmd = format!("mkdir -p {q_dir} && tar -xzf - -C {q_dir}");
        let mut channel = session.handle.channel_open_session().await?;
        channel.exec(true, cmd).await?;

        for chunk in archive_bytes.chunks(32 * 1024) {
            channel.data(chunk).await?;
        }
        channel.eof().await?;

        let mut stderr = Vec::new();
        let mut exit_status: Option<u32> = None;
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::ExtendedData { data, .. } => stderr.extend_from_slice(&data),
                russh::ChannelMsg::ExitStatus { exit_status: code } => exit_status = Some(code),
                russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                _ => {}
            }
        }
        if let Some(code) = exit_status {
            if code != 0 {
                let err = String::from_utf8_lossy(&stderr).trim().to_string();
                return Err(anyhow!("远端解压失败 (code {code}): {err}"));
            }
        }
        Ok((total, included, skipped))
    }

    /// 打包下载：远端 tar.gz 压缩流式传回本地并自动解压到目标目录
    pub async fn sftp_pack_download(
        &self,
        session_id: &str,
        remote_path: &str,
        local_dir: &str,
    ) -> Result<u64> {
        let trimmed = remote_path.trim_end_matches('/');
        let (parent, name) = match trimmed.rsplit_once('/') {
            Some(("", n)) => ("/", n),
            Some((p, n)) => (p, n),
            None => (".", trimmed),
        };
        if name.is_empty() {
            return Err(anyhow!("无法打包下载根目录"));
        }

        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();

        let cmd = format!(
            "tar -czf - -C {} {}",
            sftp::shell_quote(parent),
            sftp::shell_quote(name)
        );
        let mut channel = session.handle.channel_open_session().await?;
        channel.exec(true, cmd).await?;

        let mut archive_bytes = Vec::new();
        let mut stderr = Vec::new();
        let mut exit_status: Option<u32> = None;
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::Data { data } => archive_bytes.extend_from_slice(&data),
                russh::ChannelMsg::ExtendedData { data, .. } => stderr.extend_from_slice(&data),
                russh::ChannelMsg::ExitStatus { exit_status: code } => exit_status = Some(code),
                russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                _ => {}
            }
        }
        if let Some(code) = exit_status {
            if code != 0 {
                let err = String::from_utf8_lossy(&stderr).trim().to_string();
                return Err(anyhow!("远端打包失败 (code {code}): {err}"));
            }
        }

        let total = archive_bytes.len() as u64;
        let dest = std::path::PathBuf::from(local_dir);
        tokio::task::spawn_blocking(move || -> Result<()> {
            let decoder = flate2::read::GzDecoder::new(std::io::Cursor::new(archive_bytes));
            let mut archive = tar::Archive::new(decoder);
            archive.unpack(&dest)?;
            Ok(())
        })
        .await??;

        Ok(total)
    }

    pub async fn sample_metrics(&self, session_id: &str) -> Result<ServerMetrics> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let start = Instant::now();
        let raw = session.exec_command(COLLECT_METRICS_CMD).await?;
        let rtt_ms = start.elapsed().as_millis() as u64;
        let mut state = session.monitor_state.lock().await;
        let mut metrics = state.parse_metrics(&raw, rtt_ms);
        if let Some(kex) = session.negotiated_kex.lock().unwrap().clone() {
            metrics.post_quantum = is_post_quantum_kex(&kex);
            metrics.kex_algorithm = kex;
        }
        Ok(metrics)
    }

    pub async fn system_info(&self, session_id: &str) -> Result<SystemInfo> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_command(COLLECT_SYSINFO_CMD).await?;
        Ok(monitor::parse_system_info(&raw))
    }

    pub async fn ops_docker_list(&self, session_id: &str) -> Result<DockerListResult> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_checked(docker::DOCKER_LIST_CMD).await?;
        Ok(docker::parse_docker_list(&raw))
    }

    pub async fn ops_docker_action(
        &self,
        session_id: &str,
        container_id: &str,
        action: &str,
    ) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_action_cmd(container_id, action)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_stats(&self, session_id: &str) -> Result<Vec<DockerContainerStat>> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_command(docker::DOCKER_STATS_CMD).await?;
        Ok(docker::parse_docker_stats(&raw))
    }

    pub async fn docker_batch_action(
        &self,
        session_id: &str,
        ids: &[String],
        action: &str,
        force: bool,
        remove_volumes: bool,
    ) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_batch_action_cmd(ids, action, force, remove_volumes)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_inspect(&self, session_id: &str, container_id: &str) -> Result<String> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_inspect_cmd(container_id)?;
        session.exec_checked(&cmd).await
    }

    pub async fn docker_run(&self, session_id: &str, input: &DockerRunInput) -> Result<String> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_run_cmd(input)?;
        session.exec_checked(&cmd).await
    }

    pub async fn docker_prune_containers(&self, session_id: &str) -> Result<String> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        session.exec_checked(docker::DOCKER_CONTAINER_PRUNE_CMD).await
    }

    pub async fn docker_list_images(&self, session_id: &str) -> Result<Vec<DockerImage>> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_checked(docker::DOCKER_IMAGES_CMD).await?;
        Ok(docker::parse_docker_images(&raw))
    }

    pub async fn docker_pull_image(&self, session_id: &str, image: &str) -> Result<String> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_pull_cmd(image)?;
        session.exec_checked(&cmd).await
    }

    pub async fn docker_remove_image(
        &self,
        session_id: &str,
        image_id: &str,
        force: bool,
    ) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_rmi_cmd(image_id, force)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_prune_images(&self, session_id: &str) -> Result<String> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        session.exec_checked(docker::DOCKER_IMAGE_PRUNE_CMD).await
    }

    pub async fn docker_list_compose(&self, session_id: &str) -> Result<DockerComposeListResult> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_checked(docker::DOCKER_COMPOSE_LIST_CMD).await?;
        Ok(docker::parse_docker_compose_list(&raw))
    }

    pub async fn docker_compose_action(
        &self,
        session_id: &str,
        config_file: &str,
        action: &str,
    ) -> Result<String> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_compose_action_cmd(config_file, action)?;
        session.exec_checked(&cmd).await
    }

    pub async fn docker_list_networks(&self, session_id: &str) -> Result<Vec<DockerNetwork>> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_checked(docker::DOCKER_NETWORKS_CMD).await?;
        Ok(docker::parse_docker_networks(&raw))
    }

    pub async fn docker_create_network(
        &self,
        session_id: &str,
        name: &str,
        driver: &str,
    ) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_network_create_cmd(name, driver)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_remove_network(&self, session_id: &str, id: &str) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_network_rm_cmd(id)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_prune_networks(&self, session_id: &str) -> Result<String> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        session.exec_checked(docker::DOCKER_NETWORK_PRUNE_CMD).await
    }

    pub async fn docker_list_volumes(&self, session_id: &str) -> Result<Vec<DockerVolume>> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_checked(docker::DOCKER_VOLUMES_CMD).await?;
        Ok(docker::parse_docker_volumes(&raw))
    }

    pub async fn docker_create_volume(&self, session_id: &str, name: &str) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_volume_create_cmd(name)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_remove_volume(&self, session_id: &str, name: &str) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_volume_rm_cmd(name)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_prune_volumes(&self, session_id: &str) -> Result<String> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        session.exec_checked(docker::DOCKER_VOLUME_PRUNE_CMD).await
    }

    pub async fn docker_overview(&self, session_id: &str) -> Result<DockerOverview> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_command(docker::DOCKER_OVERVIEW_CMD).await?;
        Ok(docker::parse_docker_overview(&raw))
    }

    pub async fn docker_rename(
        &self,
        session_id: &str,
        container_id: &str,
        new_name: &str,
    ) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_docker_rename_cmd(container_id, new_name)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_ensure_dir(&self, session_id: &str, path: &str) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = docker::build_ensure_dir_cmd(path)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    pub async fn docker_restart_daemon(&self, session_id: &str) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        session.exec_checked(docker::DOCKER_RESTART_DAEMON_CMD).await?;
        Ok(())
    }

    pub async fn ops_systemd_list(&self, session_id: &str) -> Result<SystemdListResult> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_checked(ops::SYSTEMD_LIST_CMD).await?;
        Ok(ops::parse_systemd_list(&raw))
    }

    pub async fn ops_systemd_action(
        &self,
        session_id: &str,
        unit: &str,
        action: &str,
    ) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = ops::build_systemd_action_cmd(unit, action)?;
        session.exec_checked(&cmd).await?;
        Ok(())
    }

    /// 复用父 SSH 连接新开一个容器交互式 PTY 终端，返回新的 SessionId
    pub async fn open_container_pty<F>(
        &self,
        parent_session_id: &str,
        container_id: &str,
        cols: u32,
        rows: u32,
        on_output: F,
    ) -> Result<SessionId>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
    {
        let parent = self
            .sessions
            .get(parent_session_id)
            .ok_or_else(|| anyhow!("parent session not found: {parent_session_id}"))?
            .clone();
        let cmd = ops::build_docker_exec_cmd(container_id)?;
        let mut channel = parent.handle.channel_open_session().await?;
        channel
            .request_pty(false, "xterm-256color", cols, rows, 0, 0, &[])
            .await?;
        channel.exec(true, cmd).await?;

        let (pty_tx, mut pty_rx) = mpsc::channel::<PtyCommand>(256);
        let session_id = Uuid::new_v4().to_string();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    Some(cmd) = pty_rx.recv() => {
                        match cmd {
                            PtyCommand::Write(data) => {
                                if channel.data(&data[..]).await.is_err() {
                                    break;
                                }
                            }
                            PtyCommand::Resize { cols, rows } => {
                                let _ = channel.window_change(cols, rows, 0, 0).await;
                            }
                            PtyCommand::Close => {
                                let _ = channel.eof().await;
                                let _ = channel.close().await;
                                break;
                            }
                        }
                    }
                    msg = channel.wait() => {
                        match msg {
                            Some(russh::ChannelMsg::Data { data }) => {
                                on_output(data.to_vec());
                            }
                            Some(russh::ChannelMsg::ExtendedData { data, .. }) => {
                                on_output(data.to_vec());
                            }
                            Some(russh::ChannelMsg::Eof | russh::ChannelMsg::Close) | None => {
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
        });

        let session = Arc::new(SshSessionHandle {
            id: session_id.clone(),
            host_id: parent.host_id.clone(),
            pty_tx,
            handle: Arc::clone(&parent.handle),
            sftp: OnceCell::new(),
            monitor_state: Mutex::new(MonitorState::default()),
            negotiated_kex: Arc::clone(&parent.negotiated_kex),
        });
        self.sessions.insert(session_id.clone(), session);
        Ok(session_id)
    }

    /// 启动带 PTY 的实时日志流（关闭时远端自动收到 SIGHUP 退出，避免僵尸进程）
    pub async fn start_log_stream<F>(
        &self,
        session_id: &str,
        kind: &str,
        target: &str,
        tail: Option<u32>,
        timestamps: bool,
        on_chunk: F,
    ) -> Result<String>
    where
        F: Fn(String) + Send + Sync + 'static,
    {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let cmd = ops::build_log_stream_cmd(kind, target, tail, timestamps)?;
        let mut channel = session.handle.channel_open_session().await?;
        channel
            .request_pty(false, "dumb", 200, 40, 0, 0, &[])
            .await?;
        channel.exec(true, cmd).await?;

        let stream_id = Uuid::new_v4().to_string();
        let (stop_tx, mut stop_rx) = mpsc::channel::<()>(1);
        self.log_streams.insert(stream_id.clone(), stop_tx);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = stop_rx.recv() => {
                        let _ = channel.eof().await;
                        let _ = channel.close().await;
                        break;
                    }
                    msg = channel.wait() => {
                        match msg {
                            Some(russh::ChannelMsg::Data { data }) => {
                                on_chunk(String::from_utf8_lossy(&data).into_owned());
                            }
                            Some(russh::ChannelMsg::ExtendedData { data, .. }) => {
                                on_chunk(String::from_utf8_lossy(&data).into_owned());
                            }
                            Some(russh::ChannelMsg::Eof | russh::ChannelMsg::Close) | None => {
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
        });

        Ok(stream_id)
    }

    pub async fn stop_log_stream(&self, stream_id: &str) {
        if let Some((_, tx)) = self.log_streams.remove(stream_id) {
            let _ = tx.send(()).await;
        }
    }

    pub async fn ops_cron_list(&self, session_id: &str) -> Result<CrontabResult> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();
        let raw = session.exec_command(ops::CRONTAB_LIST_CMD).await?;
        Ok(ops::parse_crontab(&raw))
    }

    /// 通过 stdin 管道安全写入 `crontab -`，由系统自动校验语法
    pub async fn ops_cron_save(&self, session_id: &str, content: &str) -> Result<()> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();

        let normalized = if content.is_empty() || content.ends_with('\n') {
            content.to_string()
        } else {
            format!("{content}\n")
        };

        let mut channel = session.handle.channel_open_session().await?;
        channel.exec(true, "crontab -").await?;
        for chunk in normalized.as_bytes().chunks(16 * 1024) {
            channel.data(chunk).await?;
        }
        channel.eof().await?;

        let mut stderr = Vec::new();
        let mut exit_status: Option<u32> = None;
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::ExtendedData { data, .. } => stderr.extend_from_slice(&data),
                russh::ChannelMsg::ExitStatus { exit_status: code } => exit_status = Some(code),
                russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                _ => {}
            }
        }
        if let Some(code) = exit_status {
            if code != 0 {
                let err = String::from_utf8_lossy(&stderr).trim().to_string();
                return Err(anyhow!(if err.is_empty() {
                    format!("crontab 保存失败 (code {code})")
                } else {
                    err
                }));
            }
        }
        Ok(())
    }

    /// 返回当前已连接且存活的主机 ID 集合（供 MCP 展示在线状态）
    pub fn connected_host_ids(&self) -> std::collections::HashSet<String> {
        self.sessions
            .iter()
            .filter(|e| !e.value().handle.is_closed())
            .map(|e| e.value().host_id.clone())
            .collect()
    }

    /// 主动剔除指定主机的已失效/僵死会话，触发下次调用时静默重连
    pub async fn evict_host_sessions(&self, host_id: &str) {
        let ids: Vec<String> = self
            .sessions
            .iter()
            .filter(|e| e.value().host_id == host_id)
            .map(|e| e.key().clone())
            .collect();
        for id in ids {
            let _ = self.disconnect(&id).await;
        }
    }

    /// 复用已有该主机的活跃会话（自动清理已断开的僵尸连接）；若未连接则静默建立后台 SSH 连接
    pub async fn ensure_host_session(
        &self,
        host: &HostConfig,
        secret: Option<String>,
    ) -> Result<SessionId> {
        let mut dead_ids = Vec::new();
        let mut alive_id = None;
        for entry in self.sessions.iter() {
            if entry.value().host_id == host.id {
                if entry.value().handle.is_closed() {
                    dead_ids.push(entry.key().clone());
                } else if alive_id.is_none() {
                    alive_id = Some(entry.key().clone());
                }
            }
        }
        for id in dead_ids {
            self.sessions.remove(&id);
        }
        if let Some(existing) = alive_id {
            return Ok(existing);
        }

        let stream = connect_stream(&host.transport, &host.host, host.port).await?;
        let config = default_ssh_config();
        let (handler, fp_err, negotiated_kex) = self.make_handler(host);
        let mut handle = match client::connect_stream(config, stream, handler).await {
            Ok(h) => h,
            Err(e) => {
                if let Some(msg) = fp_err.lock().unwrap().take() {
                    return Err(anyhow!(msg));
                }
                return Err(e.into());
            }
        };

        let auth_ok = match host.auth_type {
            AuthType::Password => {
                let pwd = secret.ok_or_else(|| anyhow!("missing password"))?;
                handle
                    .authenticate_password(&host.username, pwd)
                    .await?
                    .success()
            }
            AuthType::Key => {
                let key_path = host
                    .key_path
                    .as_deref()
                    .ok_or_else(|| anyhow!("missing private key path"))?;
                let key = russh::keys::load_secret_key(key_path, secret.as_deref())?;
                handle
                    .authenticate_publickey(
                        &host.username,
                        russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key), None),
                    )
                    .await?
                    .success()
            }
        };
        if !auth_ok {
            return Err(anyhow!("SSH authentication failed for {}", host.username));
        }

        let (pty_tx, _pty_rx) = mpsc::channel::<PtyCommand>(1);
        let session_id = Uuid::new_v4().to_string();
        let session = Arc::new(SshSessionHandle {
            id: session_id.clone(),
            host_id: host.id.clone(),
            pty_tx,
            handle: Arc::new(handle),
            sftp: OnceCell::new(),
            monitor_state: Mutex::new(MonitorState::default()),
            negotiated_kex,
        });
        self.sessions.insert(session_id.clone(), session);
        Ok(session_id)
    }

    /// 执行远程命令（带超时与最大输出截断，返回 stdout / stderr / exit_code，供 MCP 使用）
    pub async fn exec_with_timeout(
        &self,
        session_id: &str,
        cmd: &str,
        timeout_secs: u64,
        max_bytes: usize,
    ) -> Result<(String, String, Option<u32>, bool)> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();

        let fut = async {
            let mut channel = session.handle.channel_open_session().await?;
            channel.exec(true, cmd).await?;
            let mut stdout = Vec::new();
            let mut stderr = Vec::new();
            let mut exit_code = None;
            let mut truncated = false;

            while let Some(msg) = channel.wait().await {
                match msg {
                    russh::ChannelMsg::Data { data } => {
                        if stdout.len() < max_bytes {
                            let remain = max_bytes - stdout.len();
                            stdout.extend_from_slice(&data[..data.len().min(remain)]);
                            if data.len() > remain {
                                truncated = true;
                            }
                        } else {
                            truncated = true;
                        }
                    }
                    russh::ChannelMsg::ExtendedData { data, .. } => {
                        if stderr.len() < max_bytes {
                            let remain = max_bytes - stderr.len();
                            stderr.extend_from_slice(&data[..data.len().min(remain)]);
                            if data.len() > remain {
                                truncated = true;
                            }
                        } else {
                            truncated = true;
                        }
                    }
                    russh::ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                    russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                    _ => {}
                }
            }
            Ok::<_, anyhow::Error>((
                String::from_utf8_lossy(&stdout).into_owned(),
                String::from_utf8_lossy(&stderr).into_owned(),
                exit_code,
                truncated,
            ))
        };

        tokio::time::timeout(Duration::from_secs(timeout_secs.clamp(1, 300)), fut)
            .await
            .map_err(|_| anyhow!("命令执行超时（>{timeout_secs}s）"))?
    }

    /// 执行远程命令并向 stdin 写入数据（用于 sudo -S 安全传密等场景，密码不出现在命令行）
    pub async fn exec_with_stdin(
        &self,
        session_id: &str,
        cmd: &str,
        stdin_data: &[u8],
        timeout_secs: u64,
        max_bytes: usize,
    ) -> Result<(String, String, Option<u32>, bool)> {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();

        let fut = async {
            let mut channel = session.handle.channel_open_session().await?;
            channel.exec(true, cmd).await?;
            for chunk in stdin_data.chunks(32 * 1024) {
                channel.data(chunk).await?;
            }
            channel.eof().await?;

            let mut stdout = Vec::new();
            let mut stderr = Vec::new();
            let mut exit_code = None;
            let mut truncated = false;

            while let Some(msg) = channel.wait().await {
                match msg {
                    russh::ChannelMsg::Data { data } => {
                        if stdout.len() < max_bytes {
                            let remain = max_bytes - stdout.len();
                            stdout.extend_from_slice(&data[..data.len().min(remain)]);
                            if data.len() > remain {
                                truncated = true;
                            }
                        } else {
                            truncated = true;
                        }
                    }
                    russh::ChannelMsg::ExtendedData { data, .. } => {
                        if stderr.len() < max_bytes {
                            let remain = max_bytes - stderr.len();
                            stderr.extend_from_slice(&data[..data.len().min(remain)]);
                            if data.len() > remain {
                                truncated = true;
                            }
                        } else {
                            truncated = true;
                        }
                    }
                    russh::ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                    russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                    _ => {}
                }
            }
            Ok::<_, anyhow::Error>((
                String::from_utf8_lossy(&stdout).into_owned(),
                String::from_utf8_lossy(&stderr).into_owned(),
                exit_code,
                truncated,
            ))
        };

        tokio::time::timeout(Duration::from_secs(timeout_secs.clamp(1, 300)), fut)
            .await
            .map_err(|_| anyhow!("命令执行超时（>{timeout_secs}s）"))?
    }

    /// 流式执行远程长任务，实时回调输出并支持取消信号（供 MCP 后台任务使用）
    pub async fn exec_stream<F>(
        &self,
        session_id: &str,
        cmd: &str,
        mut cancel_rx: tokio::sync::oneshot::Receiver<()>,
        mut on_chunk: F,
    ) -> Result<Option<u32>>
    where
        F: FnMut(&str) + Send,
    {
        let session = self
            .sessions
            .get(session_id)
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?
            .clone();

        let mut channel = session.handle.channel_open_session().await?;
        channel.exec(true, cmd).await?;
        let mut exit_code = None;

        loop {
            tokio::select! {
                _ = &mut cancel_rx => {
                    let _ = channel.close().await;
                    return Err(anyhow!("任务已被取消"));
                }
                msg = channel.wait() => {
                    match msg {
                        Some(russh::ChannelMsg::Data { data })
                        | Some(russh::ChannelMsg::ExtendedData { data, .. }) => {
                            let text = String::from_utf8_lossy(&data);
                            on_chunk(&text);
                        }
                        Some(russh::ChannelMsg::ExitStatus { exit_status }) => {
                            exit_code = Some(exit_status);
                        }
                        Some(russh::ChannelMsg::Eof) | Some(russh::ChannelMsg::Close) | None => break,
                        _ => {}
                    }
                }
            }
        }
        Ok(exit_code)
    }

    /// 打开本地随机端口 -> 远程 target_host:target_port 的 SSH 隧道（优先复用已连上的 SSH 会话）
    pub async fn open_local_tunnel(
        &self,
        host: &HostConfig,
        secret: Option<String>,
        target_host: &str,
        target_port: u16,
    ) -> Result<LocalTunnel> {
        let handle = if let Some(existing) = self
            .sessions
            .iter()
            .find(|entry| entry.value().host_id == host.id)
            .map(|entry| Arc::clone(&entry.value().handle))
        {
            existing
        } else {
            let stream = connect_stream(&host.transport, &host.host, host.port).await?;
            let config = default_ssh_config();
            let (handler, fp_err, _kex) = self.make_handler(host);
            let mut h = match client::connect_stream(config, stream, handler).await {
                Ok(h) => h,
                Err(e) => {
                    if let Some(msg) = fp_err.lock().unwrap().take() {
                        return Err(anyhow!(msg));
                    }
                    return Err(e.into());
                }
            };
            let auth_ok = match host.auth_type {
                AuthType::Password => {
                    let pwd = secret.ok_or_else(|| anyhow!("SSH 隧道主机缺少密码"))?;
                    h.authenticate_password(&host.username, pwd).await?.success()
                }
                AuthType::Key => {
                    let key_path = host
                        .key_path
                        .as_deref()
                        .ok_or_else(|| anyhow!("SSH 隧道主机缺少私钥路径"))?;
                    let key = russh::keys::load_secret_key(key_path, secret.as_deref())?;
                    h.authenticate_publickey(
                        &host.username,
                        russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key), None),
                    )
                    .await?
                    .success()
                }
            };
            if !auth_ok {
                return Err(anyhow!("SSH 隧道认证失败: {}", host.username));
            }
            Arc::new(h)
        };

        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let local_port = listener.local_addr()?.port();
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
        let target_host = target_host.to_string();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut shutdown_rx => break,
                    accepted = listener.accept() => {
                        let Ok((mut tcp_stream, peer_addr)) = accepted else {
                            break;
                        };
                        let _ = tcp_stream.set_nodelay(true);
                        let handle_clone = Arc::clone(&handle);
                        let host_clone = target_host.clone();
                        tokio::spawn(async move {
                            let Ok(channel) = handle_clone
                                .channel_open_direct_tcpip(
                                    host_clone,
                                    target_port as u32,
                                    "127.0.0.1",
                                    peer_addr.port() as u32,
                                )
                                .await
                            else {
                                return;
                            };
                            let mut ch_stream = channel.into_stream();
                            let _ = tokio::io::copy_bidirectional(&mut tcp_stream, &mut ch_stream).await;
                        });
                    }
                }
            }
        });

        Ok(LocalTunnel {
            local_port,
            _shutdown_tx: Some(shutdown_tx),
        })
    }
}

fn append_dir_filtered<W: std::io::Write>(
    builder: &mut tar::Builder<W>,
    src_dir: &std::path::Path,
    archive_prefix: &std::path::Path,
    excludes: &[String],
    included: &mut usize,
    skipped: &mut usize,
) -> Result<()> {
    builder.append_dir(archive_prefix, src_dir)?;
    for entry in std::fs::read_dir(src_dir)? {
        let entry = entry?;
        let file_name = entry.file_name();
        let name_str = file_name.to_string_lossy();
        if excludes.iter().any(|ex| ex == name_str.as_ref()) {
            *skipped += 1;
            continue;
        }
        let path = entry.path();
        let rel = archive_prefix.join(&file_name);
        let meta = std::fs::symlink_metadata(&path)?;
        if meta.is_dir() {
            append_dir_filtered(builder, &path, &rel, excludes, included, skipped)?;
        } else if meta.is_file() {
            builder.append_path_with_name(&path, &rel)?;
            *included += 1;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_post_quantum_kex_preferred_first() {
        let cfg = default_ssh_config();
        let first = cfg.preferred.kex.first().expect("kex list not empty");
        assert_eq!(first.as_ref(), "mlkem768x25519-sha256");
        assert!(is_post_quantum_kex("mlkem768x25519-sha256"));
        assert!(is_post_quantum_kex("sntrup761x25519-sha512@openssh.com"));
        assert!(!is_post_quantum_kex("curve25519-sha256"));
    }
}
