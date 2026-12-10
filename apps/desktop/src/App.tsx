import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Crown,
  FolderOpen,
  HelpCircle,
  LogIn,
  Menu,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import {
  createGroup,
  deleteGroup,
  deleteHost,
  HostConfig,
  HostInput,
  listGroups,
  listHosts,
  mcpGetState,
  mcpSetActiveHost,
  moveHostGroup,
  renameGroup,
  saveHost,
  vaultLock,
  vaultStatus,
  VaultStatus,
} from "./api/tauri";
import { check, Update } from "@tauri-apps/plugin-updater";
import { listen } from "@tauri-apps/api/event";
import { useAppStore } from "./stores/appStore";
import { useMonitorStore } from "./stores/monitorStore";
import { TerminalView } from "./components/TerminalView";
import { HostModal } from "./components/HostModal";
import { SftpPanel } from "./components/SftpPanel";
import { MonitorSidebar } from "./components/MonitorSidebar";
import { HostSidebar } from "./components/HostSidebar";
import { McpModal } from "./components/McpModal";
import { AiActivityPanel } from "./components/AiActivityPanel";
import { LockScreen } from "./components/LockScreen";
import { SecurityModal } from "./components/SecurityModal";
import { LicenseModal } from "./components/LicenseModal";
import { UpdateModal } from "./components/UpdateModal";
import {
  HelpModal,
  LoginModal,
  SettingsHubModal,
} from "./components/AppMenuModals";

export default function App() {
  const {
    hosts,
    tabs,
    activeTabId,
    bottomOpen,
    setHosts,
    openTab,
    duplicateTab,
    disconnectTab,
    reconnectTab,
    reconnectAllTabs,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    setActiveTab,
    toggleBottom,
  } = useAppStore();
  const [groups, setGroups] = useState<string[]>(["默认分组"]);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalInitialGroup, setModalInitialGroup] = useState<
    string | undefined
  >(undefined);
  const [editingHost, setEditingHost] = useState<HostConfig | null>(null);

  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpRunning, setMcpRunning] = useState(false);
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [licenseModalOpen, setLicenseModalOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  const [settingsHubOpen, setSettingsHubOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [vaultChecked, setVaultChecked] = useState(false);
  const [vault, setVault] = useState<VaultStatus>({
    password_enabled: false,
    unlocked: true,
    auto_lock_minutes: 0,
    cooldown_secs: 0,
  });
  const lastActivityRef = useRef<number>(Date.now());

  const [sidebarMode, setSidebarMode] = useState<"hosts" | "monitor">("hosts");
  const [sidebarWidth, setSidebarWidth] = useState(256);
  const [bottomHeight, setBottomHeight] = useState(256);
  const [aiPanelOpen, setAiPanelOpen] = useState(true);
  const [aiPanelWidth, setAiPanelWidth] = useState(280);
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
      setSidebarWidth(
        Math.min(440, Math.max(200, startW + (ev.clientX - startX)))
      );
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
      setBottomHeight(
        Math.min(540, Math.max(150, startH - (ev.clientY - startY)))
      );
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startResizeAiPanel = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = aiPanelWidth;
    const onMove = (ev: MouseEvent) => {
      setAiPanelWidth(
        Math.min(480, Math.max(220, startW - (ev.clientX - startX)))
      );
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    if (!tabMenu && !appMenuOpen) return;
    const close = () => {
      setTabMenu(null);
      setAppMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [tabMenu, appMenuOpen]);

  const refreshData = useCallback(async () => {
    try {
      const [h, g] = await Promise.all([listHosts(), listGroups()]);
      setHosts(h);
      setGroups(g);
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
    const updateTimer = window.setTimeout(() => {
      check()
        .then((u) => {
          if (u) setAvailableUpdate(u);
        })
        .catch(() => {});
    }, 2000);
    let unlistenMcp: (() => void) | undefined;
    listen("mcp-updated", () => {
      // AI 更新主机档案后自动刷新本地主机列表
      listHosts()
        .then((h) => setHosts(h))
        .catch(() => {});
    })
      .then((fn) => {
        unlistenMcp = fn;
      })
      .catch(() => {});
    return () => {
      window.clearTimeout(updateTimer);
      unlistenMcp?.();
    };
  }, [vaultChecked, vault.unlocked, refreshData, setHosts]);

  const handleManualLock = useCallback(async () => {
    try {
      const next = await vaultLock();
      closeAllTabs();
      setHosts([]);
      setGroups(["默认分组"]);
      setMcpRunning(false);
      setSecurityModalOpen(false);
      setLicenseModalOpen(false);
      setMcpModalOpen(false);
      setVault(next);
    } catch {
      // ignore if password not enabled
    }
  }, [closeAllTabs, setHosts]);

  // 闲置自动锁定监听
  useEffect(() => {
    if (
      !vault.password_enabled ||
      !vault.unlocked ||
      vault.auto_lock_minutes <= 0
    ) {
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
  }, [
    vault.password_enabled,
    vault.unlocked,
    vault.auto_lock_minutes,
    handleManualLock,
  ]);

  const activeTab = tabs.find((t) => t.tabId === activeTabId);
  const hostSessionId = activeTab?.sessionId;
  const activeHostId = activeTab?.host.id ?? null;

  useEffect(() => {
    if (!vaultChecked || !vault.unlocked) return;
    mcpSetActiveHost(activeHostId).catch(() => {});
  }, [vaultChecked, vault.unlocked, activeHostId]);

  const pruneMonitorSessions = useMonitorStore((s) => s.pruneSessions);
  useEffect(() => {
    const liveIds = new Set<string>();
    for (const tab of tabs) {
      if (tab.status !== "closed" && tab.status !== "error" && tab.sessionId) {
        liveIds.add(tab.sessionId);
      }
    }
    pruneMonitorSessions(liveIds);
  }, [tabs, pruneMonitorSessions]);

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
      {/* 左侧栏：主机 | 监控 */}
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
          </div>
          <button
            onClick={() => openNewHostModal()}
            title="新建 SSH 主机"
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        {sidebarMode === "monitor" && hostSessionId && activeTab?.host ? (
          <MonitorSidebar
            sessionId={hostSessionId}
            hostId={activeTab.host.id}
            hostName={activeTab.host.name}
            hostIp={activeTab.host.host}
            hostNotes={
              hosts.find((h) => h.id === activeTab.host.id)?.notes ??
              activeTab.host.notes
            }
            onNotesSaved={() => {
              refreshData();
            }}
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

      {/* 右侧：主终端工作区 + 底部 SFTP 文件面板 */}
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
                      tab.status === "connected"
                        ? "bg-emerald-400"
                        : tab.status === "error"
                        ? "bg-red-400"
                        : tab.status === "closed"
                        ? "bg-zinc-500"
                        : "bg-amber-400"
                    }`}
                  />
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

          <div className="relative flex items-center">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setAppMenuOpen((v) => !v);
              }}
              title="菜单"
              className={`relative rounded-md p-1.5 transition-colors ${
                appMenuOpen
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              }`}
            >
              <Menu className="h-4 w-4" />
              {availableUpdate && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>

            {appMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-9 z-50 w-44 rounded-lg border border-zinc-700/90 bg-zinc-900 py-1 text-xs text-zinc-200 shadow-2xl"
              >
                <button
                  onClick={() => {
                    setAppMenuOpen(false);
                    setLoginModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录</span>
                </button>

                <button
                  onClick={() => {
                    setAppMenuOpen(false);
                    setSettingsHubOpen(true);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
                >
                  <Settings className="h-3.5 w-3.5" />
                  <span>设置</span>
                </button>

                <div className="my-1 border-t border-zinc-800" />

                <button
                  onClick={() => {
                    setAppMenuOpen(false);
                    setUpdateModalOpen(true);
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
                >
                  <span className="flex items-center gap-2">
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>检查软件更新</span>
                  </span>
                  {availableUpdate && (
                    <span className="rounded bg-emerald-500/20 px-1 py-0.2 font-mono text-[9px] text-emerald-300">
                      v{availableUpdate.version}
                    </span>
                  )}
                </button>

                <button
                  onClick={() => {
                    setAppMenuOpen(false);
                    setHelpModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  <span>帮助</span>
                </button>

                <div className="my-1 border-t border-zinc-800" />

                <button
                  onClick={() => {
                    setAppMenuOpen(false);
                    setLicenseModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-amber-300 hover:bg-sky-600 hover:text-white"
                >
                  <Crown className="h-3.5 w-3.5" />
                  <span>升级</span>
                </button>
              </div>
            )}
          </div>
        </header>

        {/* 主工作区：左侧 SSH 终端 + 右侧 AI 操作动态流 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="relative min-w-0 flex-1 bg-zinc-950">
            {tabs.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-500">
                <TerminalIcon className="h-10 w-10 text-zinc-700" />
                <p className="text-sm">双击左侧主机开始工作</p>
              </div>
            ) : (
              tabs.map((tab) => (
                <TerminalView
                  key={tab.tabId}
                  tab={tab}
                  active={tab.tabId === activeTabId}
                />
              ))
            )}
          </div>

          {aiPanelOpen && (
            <>
              <div
                onMouseDown={startResizeAiPanel}
                className="w-1 shrink-0 cursor-col-resize bg-zinc-800/80 transition-colors hover:bg-sky-500/70"
              />
              <aside
                style={{ width: aiPanelWidth }}
                className="shrink-0 overflow-hidden"
              >
                <AiActivityPanel
                  activeHostName={activeTab?.host.name}
                  activeHostIp={activeTab?.host.host}
                  onOpenSettings={() => setMcpModalOpen(true)}
                  onRunningChange={setMcpRunning}
                />
              </aside>
            </>
          )}
        </div>

        {/* 底部 SFTP 文件面板（支持顶部拖拽调高） */}
        {bottomOpen && (
          <>
            <div
              onMouseDown={startResizeBottom}
              className="h-1 shrink-0 cursor-row-resize bg-zinc-800/80 transition-colors hover:bg-sky-500/70"
            />
            <section
              style={{ height: bottomHeight }}
              className="flex shrink-0 flex-col bg-zinc-900/60"
            >
              <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-zinc-800 bg-zinc-900/80 px-3 text-xs text-zinc-200">
                <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                <span>文件 (SFTP)</span>
              </div>
              <SftpPanel sessionId={hostSessionId} />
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

      {licenseModalOpen && (
        <LicenseModal
          onOpenLogin={() => setLoginModalOpen(true)}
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

      {settingsHubOpen && (
        <SettingsHubModal
          mcpRunning={mcpRunning}
          vault={vault}
          bottomOpen={bottomOpen}
          aiPanelOpen={aiPanelOpen}
          onToggleBottom={toggleBottom}
          onToggleAiPanel={() => setAiPanelOpen((v) => !v)}
          onOpenMcp={() => setMcpModalOpen(true)}
          onOpenSecurity={() => setSecurityModalOpen(true)}
          onLockNow={handleManualLock}
          onClose={() => setSettingsHubOpen(false)}
        />
      )}

      {helpModalOpen && (
        <HelpModal onClose={() => setHelpModalOpen(false)} />
      )}

      {loginModalOpen && (
        <LoginModal
          onClose={() => setLoginModalOpen(false)}
          onOpenUpgrade={() => setLicenseModalOpen(true)}
        />
      )}

      {/* 标签栏右键菜单 */}
      {tabMenu &&
        (() => {
          const targetTab = tabs.find((t) => t.tabId === tabMenu.tabId);
          if (!targetTab) return null;
          const canConnect =
            targetTab.status === "closed" || targetTab.status === "error";
          const canConnectAll = tabs.some(
            (t) => t.status === "closed" || t.status === "error"
          );
          const canDisconnect =
            targetTab.status === "connected" ||
            targetTab.status === "connecting";
          const canCloseOthers = tabs.length > 1;
          return (
            <div
              style={{ left: tabMenu.x, top: tabMenu.y }}
              onClick={(e) => e.stopPropagation()}
              className="fixed z-50 w-40 rounded-lg border border-zinc-700/90 bg-zinc-900 py-1 text-xs text-zinc-200 shadow-2xl"
            >
              <button
                onClick={() => {
                  duplicateTab(targetTab.tabId);
                  setTabMenu(null);
                }}
                className="flex w-full items-center px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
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
