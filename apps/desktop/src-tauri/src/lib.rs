use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use finalshell_core::{
    crypto::Zeroizing, Database, DbConnectionConfig, DbConnectionInput, HostConfig, HostInput,
    Vault, VaultStatus, VaultStore,
};
use finalshell_db::{ColumnSchema, DbManager, QueryResult, TableInfo};
use finalshell_license::{
    compute_machine_id, configured_policy_url, configured_public_key_b64, Feature, LicenseManager,
    LicenseStatus, SignedPolicy,
};
use finalshell_mcp::{McpConfig, McpController, McpStateSnapshot};
use finalshell_ssh::{
    CrontabResult, DockerComposeListResult, DockerContainerStat, DockerImage, DockerListResult,
    DockerNetwork, DockerOverview, DockerRunInput, DockerVolume, ServerMetrics, SessionManager,
    SftpDirListing, SystemInfo, SystemdListResult, TransferProgress,
};
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    Manager, State,
};

const META_LICENSE_CERT: &str = "license_cert";
const META_CACHED_POLICY: &str = "cached_policy";
const META_LAST_SEEN_AT: &str = "license_last_seen_at";

pub struct UnlockedServices {
    pub vault: Vault,
    pub db: Arc<Database>,
    pub license: Arc<LicenseManager>,
    pub sessions: Arc<SessionManager>,
    pub db_manager: Arc<DbManager>,
    pub mcp: Arc<McpController>,
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub vault_store: Arc<VaultStore>,
    pub services: RwLock<Option<Arc<UnlockedServices>>>,
}

impl AppState {
    fn is_unlocked(&self) -> bool {
        self.services.read().unwrap().is_some()
    }

    fn require_unlocked(&self) -> Result<Arc<UnlockedServices>, String> {
        self.services
            .read()
            .unwrap()
            .clone()
            .ok_or_else(|| "VAULT_LOCKED".to_string())
    }

    fn require_feature(&self, feature: Feature) -> Result<Arc<UnlockedServices>, String> {
        let svc = self.require_unlocked()?;
        svc.license.require(feature).map_err(|e| e.to_string())?;
        Ok(svc)
    }

    fn boot_services(&self, vault: Vault) -> Result<Arc<UnlockedServices>, String> {
        let db_path = self.data_dir.join("rustshell.db");
        let db = Arc::new(Database::open(&db_path, vault.clone()).map_err(|e| e.to_string())?);

        let cached_policy = db.get_meta(META_CACHED_POLICY).ok().flatten();
        let cached_license = db.get_meta(META_LICENSE_CERT).ok().flatten();
        let persisted_last_seen = db
            .get_meta(META_LAST_SEEN_AT)
            .ok()
            .flatten()
            .and_then(|s| s.parse::<i64>().ok());

        let machine_id = compute_machine_id(&self.data_dir.to_string_lossy());
        let license = Arc::new(
            LicenseManager::new(
                configured_public_key_b64(),
                machine_id,
                configured_policy_url().map(String::from),
                cached_policy.as_deref(),
                cached_license.as_deref(),
                persisted_last_seen,
            )
            .map_err(|e| e.to_string())?,
        );
        let seen = license.touch_clock();
        let _ = db.set_meta(META_LAST_SEEN_AT, &seen.to_string());

        let sessions = Arc::new(SessionManager::new(Arc::clone(&db)));
        let db_manager = Arc::new(DbManager::new());
        let mcp = Arc::new(McpController::new(
            self.data_dir.join("mcp_config.enc"),
            Arc::clone(&db),
            Arc::clone(&sessions),
            Arc::clone(&db_manager),
        ));
        let svc = Arc::new(UnlockedServices {
            vault,
            db,
            license,
            sessions,
            db_manager,
            mcp,
        });
        *self.services.write().unwrap() = Some(Arc::clone(&svc));
        Ok(svc)
    }
}

fn spawn_post_unlock_tasks(svc: Arc<UnlockedServices>) {
    tauri::async_runtime::spawn(async move {
        if let Ok(Some((signed, _))) = svc.license.fetch_remote_policy().await {
            if let Ok(raw) = serde_json::to_string(&signed) {
                let _ = svc.db.set_meta(META_CACHED_POLICY, &raw);
            }
        }
        let seen = svc.license.touch_clock();
        let _ = svc.db.set_meta(META_LAST_SEEN_AT, &seen.to_string());

        if svc.license.is_allowed(Feature::McpServer) {
            svc.mcp.auto_start_if_enabled().await;
        }
    });
}

#[tauri::command]
fn vault_status(state: State<'_, AppState>) -> VaultStatus {
    state.vault_store.status(state.is_unlocked())
}

#[tauri::command]
async fn vault_unlock(
    state: State<'_, AppState>,
    password: String,
) -> Result<VaultStatus, String> {
    let password = Zeroizing::new(password);
    if state.is_unlocked() {
        return Ok(state.vault_store.status(true));
    }
    let store = Arc::clone(&state.vault_store);
    let vault = tokio::task::spawn_blocking(move || store.unlock_with_password(&password))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let svc = state.boot_services(vault)?;
    spawn_post_unlock_tasks(svc);
    Ok(state.vault_store.status(true))
}

#[tauri::command]
async fn vault_lock(state: State<'_, AppState>) -> Result<VaultStatus, String> {
    let status = state.vault_store.status(state.is_unlocked());
    if !status.password_enabled {
        return Err("尚未开启启动密码，无法锁定".to_string());
    }
    let taken = state.services.write().unwrap().take();
    if let Some(svc) = taken {
        let _ = svc.mcp.stop().await;
        svc.db_manager.disconnect_all().await;
        svc.sessions.disconnect_all().await;
        drop(svc);
    }
    Ok(state.vault_store.status(false))
}

#[tauri::command]
async fn vault_enable_password(
    state: State<'_, AppState>,
    new_password: String,
) -> Result<VaultStatus, String> {
    let new_password = Zeroizing::new(new_password);
    let svc = state.require_unlocked()?;
    let store = Arc::clone(&state.vault_store);
    let vault = svc.vault.clone();
    tokio::task::spawn_blocking(move || store.enable_password(&vault, &new_password))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(state.vault_store.status(true))
}

#[tauri::command]
async fn vault_change_password(
    state: State<'_, AppState>,
    old_password: String,
    new_password: String,
) -> Result<VaultStatus, String> {
    let old_password = Zeroizing::new(old_password);
    let new_password = Zeroizing::new(new_password);
    let _ = state.require_unlocked()?;
    let store = Arc::clone(&state.vault_store);
    tokio::task::spawn_blocking(move || store.change_password(&old_password, &new_password))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(state.vault_store.status(true))
}

#[tauri::command]
async fn vault_disable_password(
    state: State<'_, AppState>,
    current_password: String,
) -> Result<VaultStatus, String> {
    let current_password = Zeroizing::new(current_password);
    let _ = state.require_unlocked()?;
    let store = Arc::clone(&state.vault_store);
    tokio::task::spawn_blocking(move || store.disable_password(&current_password))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(state.vault_store.status(true))
}

#[tauri::command]
fn vault_set_auto_lock(
    state: State<'_, AppState>,
    minutes: u32,
) -> Result<VaultStatus, String> {
    let _ = state.require_unlocked()?;
    state
        .vault_store
        .set_auto_lock_minutes(minutes)
        .map_err(|e| e.to_string())?;
    Ok(state.vault_store.status(true))
}

#[tauri::command]
async fn vault_reset_all(state: State<'_, AppState>) -> Result<VaultStatus, String> {
    let taken = state.services.write().unwrap().take();
    if let Some(svc) = taken {
        let _ = svc.mcp.stop().await;
        svc.db_manager.disconnect_all().await;
        svc.sessions.disconnect_all().await;
        drop(svc);
    }
    state
        .vault_store
        .wipe_all_data()
        .map_err(|e| e.to_string())?;
    if let Some(vault) = state
        .vault_store
        .try_auto_unlock()
        .map_err(|e| e.to_string())?
    {
        let _ = state.boot_services(vault)?;
    }
    Ok(state.vault_store.status(state.is_unlocked()))
}

#[tauri::command]
fn host_list(state: State<'_, AppState>) -> Result<Vec<HostConfig>, String> {
    state.require_unlocked()?.db.list_hosts().map_err(|e| e.to_string())
}

#[tauri::command]
fn host_save(state: State<'_, AppState>, input: HostInput) -> Result<HostConfig, String> {
    state.require_unlocked()?.db.save_host(input).map_err(|e| e.to_string())
}

#[tauri::command]
fn host_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.require_unlocked()?.db.delete_host(&id).map_err(|e| e.to_string())
}

#[tauri::command]
fn host_clear_fingerprint(
    state: State<'_, AppState>,
    host: String,
    port: u16,
) -> Result<(), String> {
    state.require_unlocked()?
        .db
        .clear_host_fingerprint(&host, port)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn group_list(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.require_unlocked()?.db.list_groups().map_err(|e| e.to_string())
}

#[tauri::command]
fn group_create(state: State<'_, AppState>, name: String) -> Result<(), String> {
    state.require_unlocked()?.db.create_group(&name).map_err(|e| e.to_string())
}

#[tauri::command]
fn group_rename(
    state: State<'_, AppState>,
    old_name: String,
    new_name: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .db
        .rename_group(&old_name, &new_name)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn group_delete(state: State<'_, AppState>, name: String) -> Result<(), String> {
    state.require_unlocked()?.db.delete_group(&name).map_err(|e| e.to_string())
}

#[tauri::command]
fn host_move_group(
    state: State<'_, AppState>,
    host_id: String,
    group_name: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .db
        .move_host_group(&host_id, &group_name)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ssh_connect(
    state: State<'_, AppState>,
    host_id: String,
    cols: u32,
    rows: u32,
    on_data: Channel<InvokeResponseBody>,
) -> Result<String, String> {
    let (host, secret) = state.require_unlocked()?
        .db
        .get_host_with_secret(&host_id)
        .map_err(|e| e.to_string())?;

    state.require_unlocked()?
        .sessions
        .connect_pty(&host, secret, cols, rows, move |chunk| {
            let _ = on_data.send(InvokeResponseBody::Raw(chunk));
        })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ssh_write(
    state: State<'_, AppState>,
    session_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .write(&session_id, data)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ssh_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .resize(&session_id, cols, rows)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ssh_disconnect(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .disconnect(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_list_dir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<SftpDirListing, String> {
    state.require_unlocked()?
        .sessions
        .sftp_list_dir(&session_id, &path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_upload(
    state: State<'_, AppState>,
    session_id: String,
    local_path: String,
    remote_path: String,
    on_progress: Channel<TransferProgress>,
) -> Result<u64, String> {
    state.require_unlocked()?
        .sessions
        .sftp_upload(&session_id, &local_path, &remote_path, move |p| {
            let _ = on_progress.send(p);
        })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_download(
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    local_path: String,
    on_progress: Channel<TransferProgress>,
) -> Result<u64, String> {
    state.require_unlocked()?
        .sessions
        .sftp_download(&session_id, &remote_path, &local_path, move |p| {
            let _ = on_progress.send(p);
        })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_mkdir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .sftp_mkdir(&session_id, &path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_delete(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .sftp_delete(&session_id, &path, is_dir)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_rename(
    state: State<'_, AppState>,
    session_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .sftp_rename(&session_id, &old_path, &new_path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_create_file(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .sftp_create_file(&session_id, &path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_read_text(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<String, String> {
    state.require_unlocked()?
        .sessions
        .sftp_read_text(&session_id, &path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_write_text(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    content: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .sftp_write_text(&session_id, &path, &content)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_chmod(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    mode: String,
    recursive: bool,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .sftp_chmod(&session_id, &path, &mode, recursive)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_fast_delete(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .sftp_fast_delete(&session_id, &path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_pack_upload(
    state: State<'_, AppState>,
    session_id: String,
    local_path: String,
    remote_dir: String,
) -> Result<u64, String> {
    state
        .require_feature(Feature::PackTransfer)?
        .sessions
        .sftp_pack_upload(&session_id, &local_path, &remote_dir)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sftp_pack_download(
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    local_dir: String,
) -> Result<u64, String> {
    state
        .require_feature(Feature::PackTransfer)?
        .sessions
        .sftp_pack_download(&session_id, &remote_path, &local_dir)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn monitor_sample(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<ServerMetrics, String> {
    state.require_unlocked()?
        .sessions
        .sample_metrics(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn monitor_system_info(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<SystemInfo, String> {
    state.require_unlocked()?
        .sessions
        .system_info(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ops_docker_list(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<DockerListResult, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .ops_docker_list(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ops_docker_action(
    state: State<'_, AppState>,
    session_id: String,
    container_id: String,
    action: String,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .ops_docker_action(&session_id, &container_id, &action)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ops_docker_exec_tab(
    state: State<'_, AppState>,
    parent_session_id: String,
    container_id: String,
    cols: u32,
    rows: u32,
    on_data: Channel<InvokeResponseBody>,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .open_container_pty(&parent_session_id, &container_id, cols, rows, move |chunk| {
            let _ = on_data.send(InvokeResponseBody::Raw(chunk));
        })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_stats(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<DockerContainerStat>, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_stats(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_batch_action(
    state: State<'_, AppState>,
    session_id: String,
    ids: Vec<String>,
    action: String,
    force: bool,
    remove_volumes: bool,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_batch_action(&session_id, &ids, &action, force, remove_volumes)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_inspect(
    state: State<'_, AppState>,
    session_id: String,
    container_id: String,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_inspect(&session_id, &container_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_run(
    state: State<'_, AppState>,
    session_id: String,
    input: DockerRunInput,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_run(&session_id, &input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_prune_containers(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_prune_containers(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_list_images(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<DockerImage>, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_list_images(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_pull_image(
    state: State<'_, AppState>,
    session_id: String,
    image: String,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_pull_image(&session_id, &image)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_remove_image(
    state: State<'_, AppState>,
    session_id: String,
    image_id: String,
    force: bool,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_remove_image(&session_id, &image_id, force)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_prune_images(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_prune_images(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_list_compose(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<DockerComposeListResult, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_list_compose(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_compose_action(
    state: State<'_, AppState>,
    session_id: String,
    config_file: String,
    action: String,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_compose_action(&session_id, &config_file, &action)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_list_networks(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<DockerNetwork>, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_list_networks(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_create_network(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    driver: String,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_create_network(&session_id, &name, &driver)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_remove_network(
    state: State<'_, AppState>,
    session_id: String,
    id: String,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_remove_network(&session_id, &id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_prune_networks(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_prune_networks(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_list_volumes(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<DockerVolume>, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_list_volumes(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_create_volume(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_create_volume(&session_id, &name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_remove_volume(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_remove_volume(&session_id, &name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_prune_volumes(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<String, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_prune_volumes(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_overview(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<DockerOverview, String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_overview(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_rename(
    state: State<'_, AppState>,
    session_id: String,
    container_id: String,
    new_name: String,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_rename(&session_id, &container_id, &new_name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_ensure_dir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_ensure_dir(&session_id, &path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_restart_daemon(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    state
        .require_feature(Feature::DockerWorkspace)?
        .sessions
        .docker_restart_daemon(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ops_systemd_list(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<SystemdListResult, String> {
    state.require_unlocked()?
        .sessions
        .ops_systemd_list(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ops_systemd_action(
    state: State<'_, AppState>,
    session_id: String,
    unit: String,
    action: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .ops_systemd_action(&session_id, &unit, &action)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ops_log_stream_start(
    state: State<'_, AppState>,
    session_id: String,
    kind: String,
    target: String,
    tail: Option<u32>,
    timestamps: Option<bool>,
    on_chunk: Channel<String>,
) -> Result<String, String> {
    let svc = if kind == "docker" {
        state.require_feature(Feature::DockerWorkspace)?
    } else {
        state.require_unlocked()?
    };
    svc.sessions
        .start_log_stream(
            &session_id,
            &kind,
            &target,
            tail,
            timestamps.unwrap_or(false),
            move |chunk| {
                let _ = on_chunk.send(chunk);
            },
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ops_log_stream_stop(state: State<'_, AppState>, stream_id: String) -> Result<(), String> {
    state.require_unlocked()?.sessions.stop_log_stream(&stream_id).await;
    Ok(())
}

#[tauri::command]
async fn ops_cron_list(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<CrontabResult, String> {
    state.require_unlocked()?
        .sessions
        .ops_cron_list(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ops_cron_save(
    state: State<'_, AppState>,
    session_id: String,
    content: String,
) -> Result<(), String> {
    state.require_unlocked()?
        .sessions
        .ops_cron_save(&session_id, &content)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn db_conn_list(state: State<'_, AppState>) -> Result<Vec<DbConnectionConfig>, String> {
    state.require_unlocked()?.db.list_db_connections().map_err(|e| e.to_string())
}

#[tauri::command]
fn db_conn_save(
    state: State<'_, AppState>,
    input: DbConnectionInput,
) -> Result<DbConnectionConfig, String> {
    state.require_unlocked()?.db.save_db_connection(input).map_err(|e| e.to_string())
}

#[tauri::command]
fn db_conn_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.require_unlocked()?.db.delete_db_connection(&id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn db_connect(state: State<'_, AppState>, conn_id: String) -> Result<String, String> {
    let svc = state.require_feature(Feature::DatabaseManager)?;
    let (cfg, password) = svc
        .db
        .get_db_connection_with_secret(&conn_id)
        .map_err(|e| e.to_string())?;

    // 如绑定了 SSH 主机，自动拉起（或复用）SSH 本地端口转发隧道
    let tunnel = if let Some(ssh_host_id) = cfg.ssh_host_id.as_deref() {
        let (ssh_host, ssh_secret) = svc
            .db
            .get_host_with_secret(ssh_host_id)
            .map_err(|e| format!("读取 SSH 隧道主机失败: {e}"))?;
        let t = svc
            .sessions
            .open_local_tunnel(&ssh_host, ssh_secret, &cfg.host, cfg.port)
            .await
            .map_err(|e| format!("建立 SSH 隧道失败: {e}"))?;
        Some(t)
    } else {
        None
    };

    svc.db_manager
        .connect(&cfg, password, tunnel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn db_disconnect(state: State<'_, AppState>, db_session_id: String) -> Result<(), String> {
    state.require_unlocked()?.db_manager.disconnect(&db_session_id).await;
    Ok(())
}

#[tauri::command]
async fn db_list_databases(
    state: State<'_, AppState>,
    db_session_id: String,
) -> Result<Vec<String>, String> {
    state
        .require_feature(Feature::DatabaseManager)?
        .db_manager
        .list_databases(&db_session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn db_list_tables(
    state: State<'_, AppState>,
    db_session_id: String,
    database: String,
) -> Result<Vec<TableInfo>, String> {
    state
        .require_feature(Feature::DatabaseManager)?
        .db_manager
        .list_tables(&db_session_id, &database)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn db_table_schema(
    state: State<'_, AppState>,
    db_session_id: String,
    database: String,
    table: String,
) -> Result<Vec<ColumnSchema>, String> {
    state
        .require_feature(Feature::DatabaseManager)?
        .db_manager
        .table_schema(&db_session_id, &database, &table)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn db_execute_sql(
    state: State<'_, AppState>,
    db_session_id: String,
    database: Option<String>,
    sql: String,
) -> Result<QueryResult, String> {
    state
        .require_feature(Feature::DatabaseManager)?
        .db_manager
        .execute_sql(&db_session_id, database.as_deref(), &sql)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn mcp_get_state(state: State<'_, AppState>) -> Result<McpStateSnapshot, String> {
    Ok(state.require_unlocked()?.mcp.snapshot().await)
}

#[tauri::command]
async fn mcp_update_config(
    state: State<'_, AppState>,
    config: McpConfig,
) -> Result<McpStateSnapshot, String> {
    state
        .require_feature(Feature::McpServer)?
        .mcp
        .update_config(config)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn mcp_start(state: State<'_, AppState>) -> Result<McpStateSnapshot, String> {
    state
        .require_feature(Feature::McpServer)?
        .mcp
        .start()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn mcp_stop(state: State<'_, AppState>) -> Result<McpStateSnapshot, String> {
    Ok(state.require_unlocked()?.mcp.stop().await)
}

#[tauri::command]
async fn mcp_clear_logs(state: State<'_, AppState>) -> Result<McpStateSnapshot, String> {
    state.require_unlocked()?.mcp.clear_logs().await;
    Ok(state.require_unlocked()?.mcp.snapshot().await)
}

#[tauri::command]
fn license_status(state: State<'_, AppState>) -> Result<LicenseStatus, String> {
    let svc = state.require_unlocked()?;
    let seen = svc.license.touch_clock();
    let _ = svc.db.set_meta(META_LAST_SEEN_AT, &seen.to_string());
    Ok(svc.license.status())
}

#[tauri::command]
fn license_activate(
    state: State<'_, AppState>,
    license_key: String,
) -> Result<LicenseStatus, String> {
    let svc = state.require_unlocked()?;
    svc.license
        .activate_license(&license_key)
        .map_err(|e| e.to_string())?;
    svc.db
        .set_meta(META_LICENSE_CERT, license_key.trim())
        .map_err(|e| e.to_string())?;
    Ok(svc.license.status())
}

#[tauri::command]
fn license_clear(state: State<'_, AppState>) -> Result<LicenseStatus, String> {
    let svc = state.require_unlocked()?;
    svc.license.clear_license();
    svc.db
        .delete_meta(META_LICENSE_CERT)
        .map_err(|e| e.to_string())?;
    Ok(svc.license.status())
}

#[tauri::command]
async fn license_refresh_policy(state: State<'_, AppState>) -> Result<LicenseStatus, String> {
    let svc = state.require_unlocked()?;
    if let Some((signed, _)) = svc
        .license
        .fetch_remote_policy()
        .await
        .map_err(|e| format!("拉取远程策略失败: {e}"))?
    {
        if let Ok(raw) = serde_json::to_string(&signed) {
            let _ = svc.db.set_meta(META_CACHED_POLICY, &raw);
        }
    }
    let seen = svc.license.touch_clock();
    let _ = svc.db.set_meta(META_LAST_SEEN_AT, &seen.to_string());
    Ok(svc.license.status())
}

#[tauri::command]
fn license_apply_policy(
    state: State<'_, AppState>,
    signed_policy_json: String,
) -> Result<LicenseStatus, String> {
    let svc = state.require_unlocked()?;
    let signed: SignedPolicy = serde_json::from_str(&signed_policy_json)
        .map_err(|e| format!("策略 JSON 格式无效: {e}"))?;
    svc.license
        .apply_signed_policy(&signed)
        .map_err(|e| e.to_string())?;
    let raw = serde_json::to_string(&signed).map_err(|e| e.to_string())?;
    svc.db
        .set_meta(META_CACHED_POLICY, &raw)
        .map_err(|e| e.to_string())?;
    Ok(svc.license.status())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let vault_store = Arc::new(VaultStore::new(&data_dir));
            let app_state = AppState {
                data_dir,
                vault_store: Arc::clone(&vault_store),
                services: RwLock::new(None),
            };

            // 若未开启启动密码则自动无感解锁；若已开启启动密码则保持 Locked，等待前端密码解锁后再初始化数据库与 MCP
            if let Some(vault) = vault_store.try_auto_unlock().map_err(|e| e.to_string())? {
                let svc = app_state.boot_services(vault)?;
                spawn_post_unlock_tasks(svc);
            }

            app.manage(app_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_status,
            vault_unlock,
            vault_lock,
            vault_enable_password,
            vault_change_password,
            vault_disable_password,
            vault_set_auto_lock,
            vault_reset_all,
            host_list,
            host_save,
            host_delete,
            host_clear_fingerprint,
            group_list,
            group_create,
            group_rename,
            group_delete,
            host_move_group,
            ssh_connect,
            ssh_write,
            ssh_resize,
            ssh_disconnect,
            sftp_list_dir,
            sftp_upload,
            sftp_download,
            sftp_mkdir,
            sftp_delete,
            sftp_rename,
            sftp_create_file,
            sftp_read_text,
            sftp_write_text,
            sftp_chmod,
            sftp_fast_delete,
            sftp_pack_upload,
            sftp_pack_download,
            monitor_sample,
            monitor_system_info,
            ops_docker_list,
            ops_docker_action,
            ops_docker_exec_tab,
            docker_stats,
            docker_batch_action,
            docker_inspect,
            docker_run,
            docker_prune_containers,
            docker_list_images,
            docker_pull_image,
            docker_remove_image,
            docker_prune_images,
            docker_list_compose,
            docker_compose_action,
            docker_list_networks,
            docker_create_network,
            docker_remove_network,
            docker_prune_networks,
            docker_list_volumes,
            docker_create_volume,
            docker_remove_volume,
            docker_prune_volumes,
            docker_overview,
            docker_rename,
            docker_ensure_dir,
            docker_restart_daemon,
            ops_systemd_list,
            ops_systemd_action,
            ops_log_stream_start,
            ops_log_stream_stop,
            ops_cron_list,
            ops_cron_save,
            db_conn_list,
            db_conn_save,
            db_conn_delete,
            db_connect,
            db_disconnect,
            db_list_databases,
            db_list_tables,
            db_table_schema,
            db_execute_sql,
            mcp_get_state,
            mcp_update_config,
            mcp_start,
            mcp_stop,
            mcp_clear_logs,
            license_status,
            license_activate,
            license_clear,
            license_refresh_policy,
            license_apply_policy,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
