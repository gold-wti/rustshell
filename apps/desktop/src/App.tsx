import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDownCircle,
  Box,
  Clock,
  Cpu,
  Crown,
  Database,
  FolderOpen,
  Lock,
  PanelBottom,
  Plus,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import {
  createGroup,
  DbConnectionConfig,
  DbConnectionInput,
  deleteDbConnection,
  deleteGroup,
  deleteHost,
  HostConfig,
  HostInput,
  licenseStatus,
  LicenseStatus,
  listDbConnections,
  listGroups,
  listHosts,
  mcpGetState,
  moveHostGroup,
  renameGroup,
  saveDbConnection,
  saveHost,
  vaultLock,
  vaultStatus,
  VaultStatus,
} from "./api/tauri";
import { check, Update } from "@tauri-apps/plugin-updater";
import { BottomPanelTab, useAppStore } from "./stores/appStore";
import { TerminalView } from "./components/TerminalView";
import { HostModal } from "./components/HostModal";
import { SftpPanel } from "./components/SftpPanel";
import { MonitorSidebar } from "./components/MonitorSidebar";
import { HostSidebar } from "./components/HostSidebar";
import { OpsPanel } from "./components/OpsPanel";
import { CronPanel } from "./components/CronPanel";
import { DbSidebar } from "./components/DbSidebar";
import { DbConnModal } from "./components/DbConnModal";
import { DbWorkspace } from "./components/DbWorkspace";
import { DockerWorkspace } from "./components/DockerWorkspace";
import { McpModal } from "./components/McpModal";
import { LockScreen } from "./components/LockScreen";
import { SecurityModal } from "./components/SecurityModal";
import { LicenseModal } from "./components/LicenseModal";
import { UpdateModal } from "./components/UpdateModal";

export default function App() {
  const {
    hosts,
    tabs,
    activeTabId,
    bottomOpen,
    bottomTab,
    sftpJumpRequest,
    setHosts,
    openTab,
    openContainerTab,
    openDockerWorkspaceTab,
    openDbTab,
    duplicateTab,
    disconnectTab,
    reconnectTab,
    reconnectAllTabs,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    setActiveTab,
    toggleBottom,
    setBottomTab,
    jumpToSftpPath,
  } = useAppStore();
  const [groups, setGroups] = useState<string[]>(["默认分组"]);
  const [dbConns, setDbConns] = useState<DbConnectionConfig[]>([]);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalInitialGroup, setModalInitialGroup] = useState<
    string | undefined
  >(undefined);
  const [editingHost, setEditingHost] = useState<HostConfig | null>(null);

  const [dbModalOpen, setDbModalOpen] = useState(false);
  const [editingDb, setEditingDb] = useState<DbConnectionConfig | null>(null);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpRunning, setMcpRunning] = useState(false);
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [licenseModalOpen, setLicenseModalOpen] = useState(false);
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [vaultChecked, setVaultChecked] = useState(false);
  const [vault, setVault] = useState<VaultStatus>({
    password_enabled: false,
    unlocked: true,
    auto_lock_minutes: 0,
    cooldown_secs: 0,
  });
  const lastActivityRef = useRef<number>(Date.now());

  const [sidebarMode, setSidebarMode] = useState<"hosts" | "monitor" | "db">(
    "hosts"
  );
  const [sidebarWidth, setSidebarWidth] = useState(256);
  const [bottomHeight, setBottomHeight] = useState(256);
  const [tabMenu, setTabMenu] = useState<{
    x: number;
    y: number;
    tabId: string;
  } | null>(null);

  const startResizeSidebar = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => {
      setSidebarWidth(Math.min(440, Math.max(200, startW + (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startResizeBottom = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = bottomHeight;
    const onMove = (ev: MouseEvent) => {
      setBottomHeight(Math.min(540, Math.max(150, startH - (ev.clientY - startY))));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [tabMenu]);

  const refreshData = useCallback(async () => {
    try {
      const [h, g, d] = await Promise.all([
        listHosts(),
        listGroups(),
        listDbConnections(),
      ]);
      setHosts(h);
      setGroups(g);
      setDbConns(d);
    } catch {
      // 在纯浏览器预览模式或未解锁时忽略 Tauri IPC 报错
    }
  }, [setHosts]);

  useEffect(() => {
    vaultStatus()
      .then((st) => {
        setVault(st);
        setVaultChecked(true);
      })
      .catch(() => {
        setVaultChecked(true);
      });
  }, []);

  useEffect(() => {
    if (!vaultChecked || !vault.unlocked) return;
    refreshData();
    mcpGetState()
      .then((s) => setMcpRunning(s.running))
      .catch(() => {});
    licenseStatus()
      .then((l) => setLicense(l))
      .catch(() => {});
    const updateTimer = window.setTimeout(() => {
      check()
        .then((u) => {
          if (u) setAvailableUpdate(u);
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearTimeout(updateTimer);
  }, [vaultChecked, vault.unlocked, refreshData]);

  const handleManualLock = useCallback(async () => {
    try {
      const next = await vaultLock();
      closeAllTabs();
      setHosts([]);
      setGroups(["默认分组"]);
      setDbConns([]);
      setMcpRunning(false);
      setSecurityModalOpen(false);
      setLicenseModalOpen(false);
      setLicense(null);
      setMcpModalOpen(false);
      setVault(next);
    } catch {
      // ignore if password not enabled
    }
  }, [closeAllTabs, setHosts]);

  // 闲置自动锁定监听
  useEffect(() => {
    if (!vault.password_enabled || !vault.unlocked || vault.auto_lock_minutes <= 0) {
      return;
    }
    lastActivityRef.current = Date.now();
    const touch = () => {
      lastActivityRef.current = Date.now();
    };
    const events: (keyof WindowEventMap)[] = [
      "mousemove",
      "mousedown",
      "keydown",
      "wheel",
      "touchstart",
    ];
    events.forEach((ev) =>
      window.addEventListener(ev, touch, { passive: true })
    );
    const limitMs = vault.auto_lock_minutes * 60_000;
    const timer = window.setInterval(() => {
      if (Date.now() - lastActivityRef.current >= limitMs) {
        handleManualLock();
      }
    }, 10_000);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, touch));
      window.clearInterval(timer);
    };
  }, [vault.password_enabled, vault.unlocked, vault.auto_lock_minutes, handleManualLock]);

  const activeTab = tabs.find((t) => t.tabId === activeTabId);
  const isFullWorkspaceTab =
    activeTab?.kind === "db" || activeTab?.kind === "docker-workspace";

  // 根据主机 ID 解析当前存活的 SSH 会话 ID（宿主机重连后自动跟随新会话）
  const resolveHostSessionId = (hostId?: string, fallback?: string) => {
    if (hostId) {
      const liveSsh = tabs.find(
        (t) =>
          t.kind === "ssh" &&
          t.host?.id === hostId &&
          t.status === "connected" &&
          t.sessionId
      );
      if (liveSsh?.sessionId) return liveSsh.sessionId;
      // 如果原 fallback 对应的 SSH 会话已关闭，不再复用已失效的 sessionId
      const stillAlive = tabs.some(
        (t) =>
          t.kind === "ssh" &&
          t.sessionId === fallback &&
          t.status === "connected"
      );
      return stillAlive ? fallback : undefined;
    }
    return fallback;
  };

  // 容器终端 / Docker 工作台 Tab 复用宿主机连接提供监控 / SFTP / Docker / Systemd / Cron 能力
  const hostSessionId =
    activeTab && activeTab.kind !== "db"
      ? activeTab.kind === "docker-workspace"
        ? resolveHostSessionId(activeTab.host?.id, activeTab.parentSessionId)
        : activeTab.parentSessionId ?? activeTab.sessionId
      : undefined;

  const prevHostSessionRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (hostSessionId && hostSessionId !== prevHostSessionRef.current) {
      setSidebarMode("monitor");
    } else if (!hostSessionId) {
      setSidebarMode((prev) => (prev === "monitor" ? "hosts" : prev));
    }
    prevHostSessionRef.current = hostSessionId;
  }, [hostSessionId]);

  const handleSaveHost = async (input: HostInput) => {
    await saveHost(input);
    await refreshData();
  };

  const handleDeleteHost = async (id: string) => {
    await deleteHost(id);
    await refreshData();
  };

  const handleMoveHost = async (hostId: string, groupName: string) => {
    await moveHostGroup(hostId, groupName);
    await refreshData();
  };

  const handleCreateGroup = async (name: string) => {
    await createGroup(name);
    await refreshData();
  };

  const handleRenameGroup = async (oldName: string, newName: string) => {
    await renameGroup(oldName, newName);
    await refreshData();
  };

  const handleDeleteGroup = async (name: string) => {
    await deleteGroup(name);
    await refreshData();
  };

  const handleSaveDbConn = async (input: DbConnectionInput) => {
    await saveDbConnection(input);
    await refreshData();
  };

  const handleDeleteDbConn = async (id: string) => {
    await deleteDbConnection(id);
    await refreshData();
  };

  const openNewHostModal = (groupName?: string) => {
    setEditingHost(null);
    setModalInitialGroup(groupName);
    setModalOpen(true);
  };

  const openEditHostModal = (host: HostConfig) => {
    setEditingHost(host);
    setModalInitialGroup(host.group_name);
    setModalOpen(true);
  };

  const openNewDbModal = () => {
    setEditingDb(null);
    setDbModalOpen(true);
  };

  const openEditDbModal = (conn: DbConnectionConfig) => {
    setEditingDb(conn);
    setDbModalOpen(true);
  };

  if (!vaultChecked) {
    return <div className="h-screen w-screen bg-zinc-950" />;
  }

  if (!vault.unlocked) {
    return (
      <LockScreen
        onUnlocked={(next) => {
          lastActivityRef.current = Date.now();
          setVault(next);
        }}
      />
    );
  }

  return (
    <div className="flex h-screen w-screen bg-zinc-950 text-zinc-100">
      {/* 左侧栏：主机 | 监控 | 数据库 */}
      <aside
        style={{ width: sidebarWidth }}
        className="flex shrink-0 flex-col bg-zinc-900/60"
      >
        <div className="flex h-11 items-center justify-between border-b border-zinc-800 px-2">
          <div className="flex items-center gap-0.5 rounded-md bg-zinc-950/70 p-0.5 text-[11px]">
            <button
              onClick={() => setSidebarMode("hosts")}
              className={`flex items-center gap-1 rounded px-2 py-1 ${
                sidebarMode === "hosts"
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Server className="h-3 w-3" />
              <span>主机</span>
            </button>
            <button
              onClick={() => setSidebarMode("monitor")}
              disabled={!hostSessionId}
              className={`flex items-center gap-1 rounded px-2 py-1 disabled:opacity-40 ${
                sidebarMode === "monitor"
                  ? "bg-zinc-800 text-sky-400"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Activity className="h-3 w-3" />
              <span>监控</span>
            </button>
            <button
              onClick={() => setSidebarMode("db")}
              className={`flex items-center gap-1 rounded px-2 py-1 ${
                sidebarMode === "db"
                  ? "bg-zinc-800 text-amber-400"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Database className="h-3 w-3" />
              <span>数据库</span>
            </button>
          </div>
          <button
            onClick={() =>
              sidebarMode === "db" ? openNewDbModal() : openNewHostModal()
            }
            title={sidebarMode === "db" ? "新建数据库连接" : "新建 SSH 主机"}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        {sidebarMode === "monitor" && hostSessionId && activeTab?.host ? (
          <MonitorSidebar
            sessionId={hostSessionId}
            hostIp={activeTab.host.host}
          />
        ) : sidebarMode === "db" ? (
          <DbSidebar
            connections={dbConns}
            sshHosts={hosts}
            onOpen={openDbTab}
            onNew={openNewDbModal}
            onEdit={openEditDbModal}
            onDelete={handleDeleteDbConn}
          />
        ) : (
          <HostSidebar
            hosts={hosts}
            groups={groups}
            onConnect={openTab}
            onNewHost={openNewHostModal}
            onEditHost={openEditHostModal}
            onDeleteHost={handleDeleteHost}
            onMoveHost={handleMoveHost}
            onCreateGroup={handleCreateGroup}
            onRenameGroup={handleRenameGroup}
            onDeleteGroup={handleDeleteGroup}
          />
        )}
      </aside>

      {/* 左侧栏拖拽分隔线 */}
      <div
        onMouseDown={startResizeSidebar}
        className="w-1 shrink-0 cursor-col-resize bg-zinc-800/80 transition-colors hover:bg-sky-500/70"
      />

      {/* 右侧：主工作区（SSH / Docker 终端 / 数据库工作区） + 底部运维面板 */}
      <main className="flex min-w-0 flex-1 flex-col">
        {/* 顶部标签栏 */}
        <header className="flex h-11 items-center justify-between border-b border-zinc-800 bg-zinc-900/40 px-2">
          <div className="flex items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => {
              const isActive = tab.tabId === activeTabId;
              return (
                <div
                  key={tab.tabId}
                  onClick={() => setActiveTab(tab.tabId)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setTabMenu({
                      x: Math.min(e.clientX, window.innerWidth - 168),
                      y: Math.min(e.clientY, window.innerHeight - 240),
                      tabId: tab.tabId,
                    });
                  }}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs ${
                    isActive
                      ? "bg-zinc-800 text-zinc-100"
                      : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      (tab.kind === "docker-workspace"
                        ? resolveHostSessionId(
                            tab.host?.id,
                            tab.parentSessionId
                          )
                          ? "connected"
                          : "closed"
                        : tab.status) === "connected"
                        ? "bg-emerald-400"
                        : tab.status === "error"
                        ? "bg-red-400"
                        : (tab.kind === "docker-workspace"
                            ? "closed"
                            : tab.status) === "closed"
                        ? "bg-zinc-500"
                        : "bg-amber-400"
                    }`}
                  />
                  {(tab.kind === "docker" ||
                    tab.kind === "docker-workspace") && (
                    <Box className="h-3.5 w-3.5 text-sky-400" />
                  )}
                  {tab.kind === "db" && (
                    <Database className="h-3.5 w-3.5 text-amber-400" />
                  )}
                  <span>{tab.title}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.tabId);
                    }}
                    className="rounded p-0.5 hover:bg-zinc-700"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            {vault.password_enabled && (
              <button
                onClick={handleManualLock}
                title="立即锁定软件并清除内存密钥"
                className="flex items-center gap-1 rounded-md bg-amber-500/15 px-2.5 py-1 text-xs text-amber-400 hover:bg-amber-500/25"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>锁定</span>
              </button>
            )}

            {availableUpdate && (
              <button
                onClick={() => setUpdateModalOpen(true)}
                title={`发现新版本 v${availableUpdate.version}，点击更新`}
                className="flex items-center gap-1 rounded-md bg-emerald-500/15 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-500/25"
              >
                <ArrowDownCircle className="h-3.5 w-3.5" />
                <span>更新 v{availableUpdate.version}</span>
              </button>
            )}

            <button
              onClick={() => setLicenseModalOpen(true)}
              title="授权状态、云服务与软件更新"
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs ${
                license?.cloud_active
                  ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                  : "bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
              }`}
            >
              <Crown className="h-3.5 w-3.5" />
              <span>{license?.cloud_active ? "高级云" : "免费版"}</span>
            </button>

            <button
              onClick={() => setSecurityModalOpen(true)}
              title="数据加密与启动密码设置"
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs ${
                vault.password_enabled
                  ? "bg-sky-500/15 text-sky-400 hover:bg-sky-500/25"
                  : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>安全</span>
            </button>

            <button
              onClick={() => setMcpModalOpen(true)}
              title="MCP Server 设置与权限管理"
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs ${
                mcpRunning
                  ? "bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25"
                  : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  mcpRunning ? "bg-emerald-400" : "bg-zinc-500"
                }`}
              />
              <Sparkles className="h-3.5 w-3.5" />
              <span>MCP</span>
            </button>

            {!isFullWorkspaceTab && (
              <button
                onClick={toggleBottom}
                title="展开/收起底部面板"
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs ${
                  bottomOpen
                    ? "bg-sky-500/15 text-sky-400"
                    : "text-zinc-400 hover:bg-zinc-800"
                }`}
              >
                <PanelBottom className="h-3.5 w-3.5" />
                <span>工具栏</span>
              </button>
            )}
          </div>
        </header>

        {/* 主工作区 */}
        <div className="relative min-h-0 flex-1 bg-zinc-950">
          {tabs.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-500">
              <TerminalIcon className="h-10 w-10 text-zinc-700" />
              <p className="text-sm">双击左侧主机或数据库连接开始工作</p>
            </div>
          ) : (
            tabs.map((tab) =>
              tab.kind === "db" ? (
                <DbWorkspace
                  key={tab.tabId}
                  tab={tab}
                  active={tab.tabId === activeTabId}
                />
              ) : tab.kind === "docker-workspace" ? (
                (() => {
                  const liveSid = resolveHostSessionId(
                    tab.host?.id,
                    tab.parentSessionId
                  );
                  return (
                    <DockerWorkspace
                      key={tab.tabId}
                      tab={tab}
                      active={tab.tabId === activeTabId}
                      liveSessionId={liveSid}
                      onEnterContainer={
                        liveSid && tab.host
                          ? (cid, cname) =>
                              openContainerTab(tab.host!, liveSid, cid, cname)
                          : undefined
                      }
                      onOpenSftp={
                        tab.host
                          ? (path) => jumpToSftpPath(tab.host!.id, path)
                          : undefined
                      }
                    />
                  );
                })()
              ) : (
                <TerminalView
                  key={tab.tabId}
                  tab={tab}
                  active={tab.tabId === activeTabId}
                />
              )
            )
          )}
        </div>

        {/* 底部多功能面板（数据库 / Docker 工作台 Tab 时自动让出全屏高度，支持顶部拖拽调高） */}
        {!isFullWorkspaceTab && bottomOpen && (
          <>
            <div
              onMouseDown={startResizeBottom}
              className="h-1 shrink-0 cursor-row-resize bg-zinc-800/80 transition-colors hover:bg-sky-500/70"
            />
            <section
              style={{ height: bottomHeight }}
              className="flex shrink-0 flex-col bg-zinc-900/60"
            >
            <div className="flex h-8 shrink-0 items-center gap-1 border-b border-zinc-800 bg-zinc-900/80 px-2 text-xs">
              {(
                [
                  ["sftp", "文件 (SFTP)", FolderOpen],
                  ["docker", "Docker", Box],
                  ["systemd", "Systemd", Cpu],
                  ["cron", "定时任务", Clock],
                ] as [BottomPanelTab, string, typeof FolderOpen][]
              ).map(([key, label, Icon]) => {
                const active = bottomTab === key;
                return (
                  <button
                    key={key}
                    onClick={() => setBottomTab(key)}
                    className={`flex items-center gap-1.5 rounded-t px-2.5 py-1 transition-colors ${
                      active
                        ? "border-b-2 border-sky-400 bg-zinc-950/60 text-zinc-100"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {bottomTab === "sftp" ? (
              <SftpPanel
                sessionId={hostSessionId}
                jumpRequest={sftpJumpRequest}
              />
            ) : bottomTab === "cron" ? (
              <CronPanel sessionId={hostSessionId} />
            ) : (
              <OpsPanel
                mode={bottomTab}
                sessionId={hostSessionId}
                onEnterContainer={
                  hostSessionId && activeTab?.host
                    ? (cid, cname) =>
                        openContainerTab(
                          activeTab.host!,
                          hostSessionId,
                          cid,
                          cname
                        )
                    : undefined
                }
                onOpenDockerWorkspace={
                  hostSessionId && activeTab?.host
                    ? () =>
                        openDockerWorkspaceTab(activeTab.host!, hostSessionId)
                    : undefined
                }
              />
            )}
          </section>
          </>
        )}
      </main>

      {modalOpen && (
        <HostModal
          groups={groups}
          initialGroupName={modalInitialGroup}
          editingHost={editingHost}
          onClose={() => {
            setModalOpen(false);
            setEditingHost(null);
          }}
          onSubmit={handleSaveHost}
        />
      )}

      {dbModalOpen && (
        <DbConnModal
          sshHosts={hosts}
          editing={editingDb}
          onClose={() => {
            setDbModalOpen(false);
            setEditingDb(null);
          }}
          onSubmit={handleSaveDbConn}
        />
      )}

      {mcpModalOpen && (
        <McpModal
          onClose={() => setMcpModalOpen(false)}
          onRunningChange={setMcpRunning}
        />
      )}

      {securityModalOpen && (
        <SecurityModal
          status={vault}
          onStatusChange={setVault}
          onLockNow={handleManualLock}
          onClose={() => setSecurityModalOpen(false)}
        />
      )}

      {licenseModalOpen && license && (
        <LicenseModal
          status={license}
          onStatusChange={setLicense}
          onCheckUpdate={() => setUpdateModalOpen(true)}
          onClose={() => setLicenseModalOpen(false)}
        />
      )}

      {updateModalOpen && (
        <UpdateModal
          initialUpdate={availableUpdate}
          onUpdateFound={setAvailableUpdate}
          onClose={() => setUpdateModalOpen(false)}
        />
      )}

      {/* 标签栏右键菜单（复刻 FinalShell 7 项操作） */}
      {tabMenu &&
        (() => {
          const targetTab = tabs.find((t) => t.tabId === tabMenu.tabId);
          if (!targetTab) return null;
          const isDockerWs = targetTab.kind === "docker-workspace";
          const canConnect =
            !isDockerWs &&
            (targetTab.status === "closed" || targetTab.status === "error");
          const canConnectAll = tabs.some(
            (t) =>
              t.kind !== "docker-workspace" &&
              (t.status === "closed" || t.status === "error")
          );
          const canDisconnect =
            !isDockerWs &&
            (targetTab.status === "connected" ||
              targetTab.status === "connecting");
          const canCloseOthers = tabs.length > 1;
          return (
            <div
              style={{ left: tabMenu.x, top: tabMenu.y }}
              onClick={(e) => e.stopPropagation()}
              className="fixed z-50 w-40 rounded-lg border border-zinc-700/90 bg-zinc-900 py-1 text-xs text-zinc-200 shadow-2xl"
            >
              <button
                disabled={isDockerWs}
                onClick={() => {
                  duplicateTab(targetTab.tabId);
                  setTabMenu(null);
                }}
                className="flex w-full items-center px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
              >
                复制标签
              </button>

              <div className="my-1 border-t border-zinc-800" />

              <button
                disabled={!canConnect}
                onClick={() => {
                  reconnectTab(targetTab.tabId);
                  setTabMenu(null);
                }}
                className="flex w-full items-center px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
              >
                连接
              </button>
              <button
                disabled={!canConnectAll}
                onClick={() => {
                  reconnectAllTabs();
                  setTabMenu(null);
                }}
                className="flex w-full items-center px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
              >
                连接全部
              </button>

              <div className="my-1 border-t border-zinc-800" />

              <button
                disabled={!canDisconnect}
                onClick={() => {
                  disconnectTab(targetTab.tabId);
                  setTabMenu(null);
                }}
                className="flex w-full items-center px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
              >
                断开
              </button>

              <div className="my-1 border-t border-zinc-800" />

              <button
                onClick={() => {
                  closeTab(targetTab.tabId);
                  setTabMenu(null);
                }}
                className="flex w-full items-center px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                关闭
              </button>

              <div className="my-1 border-t border-zinc-800" />

              <button
                disabled={!canCloseOthers}
                onClick={() => {
                  closeOtherTabs(targetTab.tabId);
                  setTabMenu(null);
                }}
                className="flex w-full items-center px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
              >
                关闭其他
              </button>
              <button
                onClick={() => {
                  closeAllTabs();
                  setTabMenu(null);
                }}
                className="flex w-full items-center px-3 py-1.5 text-left text-red-400 hover:bg-red-600 hover:text-white"
              >
                关闭全部
              </button>
            </div>
          );
        })()}
    </div>
  );
}
