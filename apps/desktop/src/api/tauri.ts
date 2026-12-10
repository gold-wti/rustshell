import { Channel, invoke } from "@tauri-apps/api/core";

export interface VaultStatus {
  password_enabled: boolean;
  unlocked: boolean;
  auto_lock_minutes: number;
  cooldown_secs: number;
}

export async function vaultStatus(): Promise<VaultStatus> {
  return invoke<VaultStatus>("vault_status");
}

export async function vaultUnlock(password: string): Promise<VaultStatus> {
  return invoke<VaultStatus>("vault_unlock", { password });
}

export async function vaultLock(): Promise<VaultStatus> {
  return invoke<VaultStatus>("vault_lock");
}

export async function vaultEnablePassword(
  newPassword: string
): Promise<VaultStatus> {
  return invoke<VaultStatus>("vault_enable_password", { newPassword });
}

export async function vaultChangePassword(
  oldPassword: string,
  newPassword: string
): Promise<VaultStatus> {
  return invoke<VaultStatus>("vault_change_password", {
    oldPassword,
    newPassword,
  });
}

export async function vaultDisablePassword(
  currentPassword: string
): Promise<VaultStatus> {
  return invoke<VaultStatus>("vault_disable_password", { currentPassword });
}

export async function vaultSetAutoLock(minutes: number): Promise<VaultStatus> {
  return invoke<VaultStatus>("vault_set_auto_lock", { minutes });
}

export async function vaultResetAll(): Promise<VaultStatus> {
  return invoke<VaultStatus>("vault_reset_all");
}

export type AuthType = "password" | "key";
export type TransportMode = "direct" | "proxy" | "quic_accel" | "kcp_fec_accel";

export interface HostConfig {
  id: string;
  group_name: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: AuthType;
  key_path?: string | null;
  transport: TransportMode;
  notes?: string | null;
  updated_at: number;
}

export interface HostInput {
  id?: string;
  group_name: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: AuthType;
  secret?: string;
  key_path?: string;
  transport?: TransportMode;
  notes?: string;
}

export async function listHosts(): Promise<HostConfig[]> {
  return invoke<HostConfig[]>("host_list");
}

export async function saveHost(input: HostInput): Promise<HostConfig> {
  return invoke<HostConfig>("host_save", { input });
}

export async function deleteHost(id: string): Promise<void> {
  return invoke<void>("host_delete", { id });
}

export async function clearHostFingerprint(
  host: string,
  port: number
): Promise<void> {
  return invoke<void>("host_clear_fingerprint", { host, port });
}

export async function listGroups(): Promise<string[]> {
  return invoke<string[]>("group_list");
}

export async function createGroup(name: string): Promise<void> {
  return invoke<void>("group_create", { name });
}

export async function renameGroup(
  oldName: string,
  newName: string
): Promise<void> {
  return invoke<void>("group_rename", { oldName, newName });
}

export async function deleteGroup(name: string): Promise<void> {
  return invoke<void>("group_delete", { name });
}

export async function moveHostGroup(
  hostId: string,
  groupName: string
): Promise<void> {
  return invoke<void>("host_move_group", { hostId, groupName });
}

export async function updateHostNotes(
  hostId: string,
  notes: string | null
): Promise<HostConfig> {
  return invoke<HostConfig>("host_update_notes", { hostId, notes });
}

export async function connectSsh(
  hostId: string,
  cols: number,
  rows: number,
  onData: (chunk: Uint8Array) => void
): Promise<string> {
  const channel = new Channel<ArrayBuffer | number[]>();
  channel.onmessage = (payload) => {
    const bytes =
      payload instanceof ArrayBuffer
        ? new Uint8Array(payload)
        : new Uint8Array(payload);
    onData(bytes);
  };
  return invoke<string>("ssh_connect", {
    hostId,
    cols,
    rows,
    onData: channel,
  });
}

export async function writeSsh(sessionId: string, data: Uint8Array): Promise<void> {
  return invoke<void>("ssh_write", {
    sessionId,
    data: Array.from(data),
  });
}

export async function resizeSsh(
  sessionId: string,
  cols: number,
  rows: number
): Promise<void> {
  return invoke<void>("ssh_resize", { sessionId, cols, rows });
}

export async function disconnectSsh(sessionId: string): Promise<void> {
  return invoke<void>("ssh_disconnect", { sessionId });
}

export interface SftpFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified?: number | null;
  permissions?: number | null;
}

export interface SftpDirListing {
  path: string;
  entries: SftpFileEntry[];
}

export async function sftpListDir(
  sessionId: string,
  path: string
): Promise<SftpDirListing> {
  return invoke<SftpDirListing>("sftp_list_dir", { sessionId, path });
}

export interface TransferProgress {
  transferred: number;
  total: number;
}

export async function sftpUpload(
  sessionId: string,
  localPath: string,
  remotePath: string,
  onProgress?: (p: TransferProgress) => void
): Promise<number> {
  const channel = new Channel<TransferProgress>();
  channel.onmessage = (p) => onProgress?.(p);
  return invoke<number>("sftp_upload", {
    sessionId,
    localPath,
    remotePath,
    onProgress: channel,
  });
}

export async function sftpDownload(
  sessionId: string,
  remotePath: string,
  localPath: string,
  onProgress?: (p: TransferProgress) => void
): Promise<number> {
  const channel = new Channel<TransferProgress>();
  channel.onmessage = (p) => onProgress?.(p);
  return invoke<number>("sftp_download", {
    sessionId,
    remotePath,
    localPath,
    onProgress: channel,
  });
}

export async function sftpMkdir(sessionId: string, path: string): Promise<void> {
  return invoke<void>("sftp_mkdir", { sessionId, path });
}

export async function sftpDelete(
  sessionId: string,
  path: string,
  isDir: boolean
): Promise<void> {
  return invoke<void>("sftp_delete", { sessionId, path, isDir });
}

export async function sftpRename(
  sessionId: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  return invoke<void>("sftp_rename", { sessionId, oldPath, newPath });
}

export async function sftpCreateFile(
  sessionId: string,
  path: string
): Promise<void> {
  return invoke<void>("sftp_create_file", { sessionId, path });
}

export async function sftpReadText(
  sessionId: string,
  path: string
): Promise<string> {
  return invoke<string>("sftp_read_text", { sessionId, path });
}

export async function sftpWriteText(
  sessionId: string,
  path: string,
  content: string
): Promise<void> {
  return invoke<void>("sftp_write_text", { sessionId, path, content });
}

export async function sftpChmod(
  sessionId: string,
  path: string,
  mode: string,
  recursive: boolean
): Promise<void> {
  return invoke<void>("sftp_chmod", { sessionId, path, mode, recursive });
}

export async function sftpFastDelete(
  sessionId: string,
  path: string
): Promise<void> {
  return invoke<void>("sftp_fast_delete", { sessionId, path });
}

export async function sftpPackUpload(
  sessionId: string,
  localPath: string,
  remoteDir: string
): Promise<number> {
  return invoke<number>("sftp_pack_upload", { sessionId, localPath, remoteDir });
}

export async function sftpPackDownload(
  sessionId: string,
  remotePath: string,
  localDir: string
): Promise<number> {
  return invoke<number>("sftp_pack_download", {
    sessionId,
    remotePath,
    localDir,
  });
}

export interface ProcessStat {
  rss_kb: number;
  cpu_percent: number;
  command: string;
}

export interface NetInterfaceStat {
  name: string;
  rx_bytes_per_sec: number;
  tx_bytes_per_sec: number;
}

export interface DiskStat {
  mount: string;
  avail_kb: number;
  total_kb: number;
  inode_percent?: number | null;
}

export interface TcpSummary {
  established: number;
  time_wait: number;
  listen: number;
  close_wait: number;
}

export interface ListeningPort {
  port: number;
  bind: string;
  process: string;
}

export interface ServerMetrics {
  uptime_secs: number;
  load_avg: [number, number, number];
  cpu_cores: number;
  cpu_percent: number;
  cpu_user_percent: number;
  cpu_sys_percent: number;
  cpu_iowait_percent: number;
  cpu_steal_percent: number;
  mem_used_kb: number;
  mem_cache_kb: number;
  mem_total_kb: number;
  swap_used_kb: number;
  swap_total_kb: number;
  disk_read_bytes_per_sec: number;
  disk_write_bytes_per_sec: number;
  processes: ProcessStat[];
  interfaces: NetInterfaceStat[];
  disks: DiskStat[];
  tcp: TcpSummary;
  listening_ports: ListeningPort[];
  rtt_ms: number;
  kex_algorithm: string;
  post_quantum: boolean;
}

export interface SystemInfo {
  hostname: string;
  os_name: string;
  kernel: string;
  arch: string;
  cpu_model: string;
  cpu_cores: number;
  mem_total_kb: number;
  uptime_secs: number;
}

export async function monitorSample(sessionId: string): Promise<ServerMetrics> {
  return invoke<ServerMetrics>("monitor_sample", { sessionId });
}

export async function monitorSystemInfo(sessionId: string): Promise<SystemInfo> {
  return invoke<SystemInfo>("monitor_system_info", { sessionId });
}

export interface McpPermissions {
  read_hosts_monitor: boolean;
  ssh_exec: boolean;
  sftp_read: boolean;
  sftp_write: boolean;
  ops_read: boolean;
  ops_write: boolean;
}

export interface McpConfig {
  enabled: boolean;
  port: number;
  token: string;
  permissions: McpPermissions;
}

export interface McpAuditEntry {
  id: string;
  timestamp_ms: number;
  tool: string;
  target: string;
  status: "ok" | "denied" | "error";
  detail: string;
  args_summary: string;
  output_preview: string;
  est_tokens: number;
  elapsed_ms: number;
}

export interface McpActiveCall {
  id: string;
  started_at_ms: number;
  tool: string;
  target: string;
  args_summary: string;
}

export interface McpStateSnapshot {
  running: boolean;
  bound_port?: number | null;
  endpoint: string;
  config: McpConfig;
  active_calls: McpActiveCall[];
  audit_logs: McpAuditEntry[];
}

export async function mcpGetState(): Promise<McpStateSnapshot> {
  return invoke<McpStateSnapshot>("mcp_get_state");
}

export async function mcpUpdateConfig(
  config: McpConfig
): Promise<McpStateSnapshot> {
  return invoke<McpStateSnapshot>("mcp_update_config", { config });
}

export async function mcpStart(): Promise<McpStateSnapshot> {
  return invoke<McpStateSnapshot>("mcp_start");
}

export async function mcpStop(): Promise<McpStateSnapshot> {
  return invoke<McpStateSnapshot>("mcp_stop");
}

export async function mcpClearLogs(): Promise<McpStateSnapshot> {
  return invoke<McpStateSnapshot>("mcp_clear_logs");
}

export async function mcpSetActiveHost(hostId: string | null): Promise<void> {
  return invoke<void>("mcp_set_active_host", { hostId });
}

export type LicenseFeature =
  | "docker_workspace"
  | "database_manager"
  | "mcp_server"
  | "pack_transfer"
  | "cloud_sync"
  | "network_accel";

export type PolicyMode = "open_beta" | "commercial";
export type FeatureTier = "free" | "pro" | "cloud";

export interface FeatureEntitlement {
  feature: LicenseFeature;
  name: string;
  tier: FeatureTier;
  allowed: boolean;
  reason: string;
}

export interface LicenseStatus {
  machine_id: string;
  policy_mode: PolicyMode;
  policy_version: number;
  beta_active: boolean;
  beta_expires_at: number;
  pro_unlocked: boolean;
  pro_lifetime: boolean;
  cloud_active: boolean;
  cloud_expires_at?: number | null;
  license_id?: string | null;
  user_label?: string | null;
  notice?: string | null;
  purchase_url?: string | null;
  policy_url_configured: boolean;
  clock_tampered: boolean;
  features: FeatureEntitlement[];
}

export async function licenseStatus(): Promise<LicenseStatus> {
  return invoke<LicenseStatus>("license_status");
}

export async function licenseActivate(
  licenseKey: string
): Promise<LicenseStatus> {
  return invoke<LicenseStatus>("license_activate", { licenseKey });
}

export async function licenseClear(): Promise<LicenseStatus> {
  return invoke<LicenseStatus>("license_clear");
}

export async function licenseRefreshPolicy(): Promise<LicenseStatus> {
  return invoke<LicenseStatus>("license_refresh_policy");
}

export async function licenseApplyPolicy(
  signedPolicyJson: string
): Promise<LicenseStatus> {
  return invoke<LicenseStatus>("license_apply_policy", { signedPolicyJson });
}
