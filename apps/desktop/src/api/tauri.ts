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
  cpu_percent: number;
  mem_used_kb: number;
  mem_total_kb: number;
  swap_used_kb: number;
  swap_total_kb: number;
  processes: ProcessStat[];
  interfaces: NetInterfaceStat[];
  disks: DiskStat[];
  tcp: TcpSummary;
  listening_ports: ListeningPort[];
  rtt_ms: number;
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

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  ip: string;
  compose_project: string;
  created: string;
  networks: string;
}

export interface DockerListResult {
  available: boolean;
  message?: string | null;
  containers: DockerContainer[];
}

export interface DockerContainerStat {
  id: string;
  name: string;
  cpu_perc: string;
  mem_usage: string;
  mem_perc: string;
  net_io: string;
  block_io: string;
}

export interface DockerImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  created_since: string;
}

export interface DockerComposeProject {
  name: string;
  status: string;
  config_files: string;
}

export interface DockerComposeListResult {
  available: boolean;
  message?: string | null;
  projects: DockerComposeProject[];
}

export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  scope: string;
}

export interface DockerVolume {
  name: string;
  driver: string;
  mountpoint: string;
}

export interface DockerDfItem {
  kind: string;
  total_count: string;
  active: string;
  size: string;
  reclaimable: string;
}

export interface DockerOverview {
  version: string;
  df: DockerDfItem[];
}

export interface DockerRunInput {
  name: string;
  image: string;
  restart_policy: string;
  ports: string[];
  volumes: string[];
  envs: string[];
  network: string;
  privileged?: boolean;
  command?: string;
}

export interface SystemdUnit {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
}

export interface SystemdListResult {
  available: boolean;
  message?: string | null;
  units: SystemdUnit[];
}

export async function opsDockerList(
  sessionId: string
): Promise<DockerListResult> {
  return invoke<DockerListResult>("ops_docker_list", { sessionId });
}

export async function opsDockerAction(
  sessionId: string,
  containerId: string,
  action: "start" | "stop" | "restart"
): Promise<void> {
  return invoke<void>("ops_docker_action", { sessionId, containerId, action });
}

export async function opsDockerExecTab(
  parentSessionId: string,
  containerId: string,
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
  return invoke<string>("ops_docker_exec_tab", {
    parentSessionId,
    containerId,
    cols,
    rows,
    onData: channel,
  });
}

export async function dockerStats(
  sessionId: string
): Promise<DockerContainerStat[]> {
  return invoke<DockerContainerStat[]>("docker_stats", { sessionId });
}

export type DockerContainerAction =
  | "start"
  | "stop"
  | "restart"
  | "pause"
  | "unpause"
  | "kill"
  | "rm";

export async function dockerBatchAction(
  sessionId: string,
  ids: string[],
  action: DockerContainerAction,
  force = false,
  removeVolumes = false
): Promise<void> {
  return invoke<void>("docker_batch_action", {
    sessionId,
    ids,
    action,
    force,
    removeVolumes,
  });
}

export async function dockerInspect(
  sessionId: string,
  containerId: string
): Promise<string> {
  return invoke<string>("docker_inspect", { sessionId, containerId });
}

export async function dockerRun(
  sessionId: string,
  input: DockerRunInput
): Promise<string> {
  return invoke<string>("docker_run", { sessionId, input });
}

export async function dockerPruneContainers(
  sessionId: string
): Promise<string> {
  return invoke<string>("docker_prune_containers", { sessionId });
}

export async function dockerListImages(
  sessionId: string
): Promise<DockerImage[]> {
  return invoke<DockerImage[]>("docker_list_images", { sessionId });
}

export async function dockerPullImage(
  sessionId: string,
  image: string
): Promise<string> {
  return invoke<string>("docker_pull_image", { sessionId, image });
}

export async function dockerRemoveImage(
  sessionId: string,
  imageId: string,
  force = false
): Promise<void> {
  return invoke<void>("docker_remove_image", { sessionId, imageId, force });
}

export async function dockerPruneImages(sessionId: string): Promise<string> {
  return invoke<string>("docker_prune_images", { sessionId });
}

export async function dockerListCompose(
  sessionId: string
): Promise<DockerComposeListResult> {
  return invoke<DockerComposeListResult>("docker_list_compose", { sessionId });
}

export type DockerComposeAction =
  | "up"
  | "down"
  | "restart"
  | "stop"
  | "start"
  | "pull";

export async function dockerComposeAction(
  sessionId: string,
  configFile: string,
  action: DockerComposeAction
): Promise<string> {
  return invoke<string>("docker_compose_action", {
    sessionId,
    configFile,
    action,
  });
}

export async function dockerListNetworks(
  sessionId: string
): Promise<DockerNetwork[]> {
  return invoke<DockerNetwork[]>("docker_list_networks", { sessionId });
}

export async function dockerCreateNetwork(
  sessionId: string,
  name: string,
  driver = "bridge"
): Promise<void> {
  return invoke<void>("docker_create_network", { sessionId, name, driver });
}

export async function dockerRemoveNetwork(
  sessionId: string,
  id: string
): Promise<void> {
  return invoke<void>("docker_remove_network", { sessionId, id });
}

export async function dockerPruneNetworks(sessionId: string): Promise<string> {
  return invoke<string>("docker_prune_networks", { sessionId });
}

export async function dockerListVolumes(
  sessionId: string
): Promise<DockerVolume[]> {
  return invoke<DockerVolume[]>("docker_list_volumes", { sessionId });
}

export async function dockerCreateVolume(
  sessionId: string,
  name: string
): Promise<void> {
  return invoke<void>("docker_create_volume", { sessionId, name });
}

export async function dockerRemoveVolume(
  sessionId: string,
  name: string
): Promise<void> {
  return invoke<void>("docker_remove_volume", { sessionId, name });
}

export async function dockerPruneVolumes(sessionId: string): Promise<string> {
  return invoke<string>("docker_prune_volumes", { sessionId });
}

export async function dockerOverview(
  sessionId: string
): Promise<DockerOverview> {
  return invoke<DockerOverview>("docker_overview", { sessionId });
}

export async function dockerRename(
  sessionId: string,
  containerId: string,
  newName: string
): Promise<void> {
  return invoke<void>("docker_rename", { sessionId, containerId, newName });
}

export async function dockerEnsureDir(
  sessionId: string,
  path: string
): Promise<void> {
  return invoke<void>("docker_ensure_dir", { sessionId, path });
}

export async function dockerRestartDaemon(sessionId: string): Promise<void> {
  return invoke<void>("docker_restart_daemon", { sessionId });
}

export async function opsSystemdList(
  sessionId: string
): Promise<SystemdListResult> {
  return invoke<SystemdListResult>("ops_systemd_list", { sessionId });
}

export async function opsSystemdAction(
  sessionId: string,
  unit: string,
  action: "start" | "stop" | "restart" | "reload"
): Promise<void> {
  return invoke<void>("ops_systemd_action", { sessionId, unit, action });
}

export async function opsLogStreamStart(
  sessionId: string,
  kind: "docker" | "systemd",
  target: string,
  onChunk: (text: string) => void,
  options?: { tail?: number; timestamps?: boolean }
): Promise<string> {
  const channel = new Channel<string>();
  channel.onmessage = (chunk) => onChunk(chunk);
  return invoke<string>("ops_log_stream_start", {
    sessionId,
    kind,
    target,
    tail: options?.tail ?? 200,
    timestamps: options?.timestamps ?? false,
    onChunk: channel,
  });
}

export async function opsLogStreamStop(streamId: string): Promise<void> {
  return invoke<void>("ops_log_stream_stop", { streamId });
}

export interface CronJob {
  line_index: number;
  enabled: boolean;
  schedule: string;
  command: string;
}

export interface CrontabResult {
  available: boolean;
  message?: string | null;
  jobs: CronJob[];
  raw: string;
}

export async function opsCronList(sessionId: string): Promise<CrontabResult> {
  return invoke<CrontabResult>("ops_cron_list", { sessionId });
}

export async function opsCronSave(
  sessionId: string,
  content: string
): Promise<void> {
  return invoke<void>("ops_cron_save", { sessionId, content });
}

export type DbType = "mysql" | "postgres" | "redis";

export interface DbConnectionConfig {
  id: string;
  name: string;
  db_type: DbType;
  host: string;
  port: number;
  username: string;
  default_db?: string | null;
  ssh_host_id?: string | null;
  updated_at: number;
}

export interface DbConnectionInput {
  id?: string;
  name: string;
  db_type: DbType;
  host: string;
  port: number;
  username: string;
  password?: string;
  default_db?: string;
  ssh_host_id?: string;
}

export interface TableInfo {
  name: string;
  table_type: string;
  rows_estimate?: number | null;
  comment?: string | null;
}

export interface ColumnSchema {
  name: string;
  data_type: string;
  nullable: boolean;
  key: string;
  default_value?: string | null;
  comment?: string | null;
}

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  affected_rows: number;
  elapsed_ms: number;
}

export async function listDbConnections(): Promise<DbConnectionConfig[]> {
  return invoke<DbConnectionConfig[]>("db_conn_list");
}

export async function saveDbConnection(
  input: DbConnectionInput
): Promise<DbConnectionConfig> {
  return invoke<DbConnectionConfig>("db_conn_save", { input });
}

export async function deleteDbConnection(id: string): Promise<void> {
  return invoke<void>("db_conn_delete", { id });
}

export async function dbConnect(connId: string): Promise<string> {
  return invoke<string>("db_connect", { connId });
}

export async function dbDisconnect(dbSessionId: string): Promise<void> {
  return invoke<void>("db_disconnect", { dbSessionId });
}

export async function dbListDatabases(dbSessionId: string): Promise<string[]> {
  return invoke<string[]>("db_list_databases", { dbSessionId });
}

export async function dbListTables(
  dbSessionId: string,
  database: string
): Promise<TableInfo[]> {
  return invoke<TableInfo[]>("db_list_tables", { dbSessionId, database });
}

export async function dbTableSchema(
  dbSessionId: string,
  database: string,
  table: string
): Promise<ColumnSchema[]> {
  return invoke<ColumnSchema[]>("db_table_schema", {
    dbSessionId,
    database,
    table,
  });
}

export async function dbExecuteSql(
  dbSessionId: string,
  database: string | null,
  sql: string
): Promise<QueryResult> {
  return invoke<QueryResult>("db_execute_sql", { dbSessionId, database, sql });
}

export interface McpPermissions {
  read_hosts_monitor: boolean;
  ssh_exec: boolean;
  sftp_read: boolean;
  sftp_write: boolean;
  ops_read: boolean;
  ops_write: boolean;
  db_read: boolean;
  db_write: boolean;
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
  elapsed_ms: number;
}

export interface McpStateSnapshot {
  running: boolean;
  bound_port?: number | null;
  endpoint: string;
  config: McpConfig;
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
