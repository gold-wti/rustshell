import { create } from "zustand";
import { DbConnectionConfig, HostConfig } from "../api/tauri";

export type BottomPanelTab = "sftp" | "docker" | "systemd" | "cron";

export interface TerminalTab {
  tabId: string;
  kind: "ssh" | "docker" | "docker-workspace" | "db";
  title: string;
  host?: HostConfig;
  dbConfig?: DbConnectionConfig;
  parentSessionId?: string;
  containerId?: string;
  sessionId?: string;
  status: "connecting" | "connected" | "error" | "closed";
  error?: string;
  reconnectNonce: number;
}

interface AppStore {
  hosts: HostConfig[];
  tabs: TerminalTab[];
  activeTabId: string | null;
  bottomOpen: boolean;
  bottomTab: BottomPanelTab;
  sftpJumpRequest: { path: string; nonce: number } | null;
  setHosts: (hosts: HostConfig[]) => void;
  openTab: (host: HostConfig) => void;
  openContainerTab: (
    host: HostConfig,
    parentSessionId: string,
    containerId: string,
    containerName: string
  ) => void;
  openDockerWorkspaceTab: (host: HostConfig, parentSessionId: string) => void;
  openDbTab: (dbConfig: DbConnectionConfig) => void;
  duplicateTab: (tabId: string) => void;
  disconnectTab: (tabId: string) => void;
  reconnectTab: (tabId: string) => void;
  reconnectAllTabs: () => void;
  updateTab: (tabId: string, patch: Partial<TerminalTab>) => void;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (tabId: string) => void;
  closeAllTabs: () => void;
  setActiveTab: (tabId: string) => void;
  toggleBottom: () => void;
  setBottomTab: (tab: BottomPanelTab) => void;
  jumpToSftpPath: (hostId: string, path: string) => void;
}

export const useAppStore = create<AppStore>((set) => ({
  hosts: [],
  tabs: [],
  activeTabId: null,
  bottomOpen: true,
  bottomTab: "sftp",
  sftpJumpRequest: null,
  setHosts: (hosts) => set({ hosts }),
  openTab: (host) =>
    set((state) => {
      const tabId = crypto.randomUUID();
      return {
        tabs: [
          ...state.tabs,
          {
            tabId,
            kind: "ssh",
            title: host.name,
            host,
            status: "connecting",
            reconnectNonce: 0,
          },
        ],
        activeTabId: tabId,
      };
    }),
  openContainerTab: (host, parentSessionId, containerId, containerName) =>
    set((state) => {
      const tabId = crypto.randomUUID();
      return {
        tabs: [
          ...state.tabs,
          {
            tabId,
            kind: "docker",
            title: containerName,
            host,
            parentSessionId,
            containerId,
            status: "connecting",
            reconnectNonce: 0,
          },
        ],
        activeTabId: tabId,
      };
    }),
  openDockerWorkspaceTab: (host, parentSessionId) =>
    set((state) => {
      const existing = state.tabs.find(
        (t) => t.kind === "docker-workspace" && t.host?.id === host.id
      );
      if (existing) {
        return {
          tabs: state.tabs.map((t) =>
            t.tabId === existing.tabId ? { ...t, parentSessionId } : t
          ),
          activeTabId: existing.tabId,
        };
      }
      const tabId = crypto.randomUUID();
      return {
        tabs: [
          ...state.tabs,
          {
            tabId,
            kind: "docker-workspace",
            title: `Docker · ${host.name}`,
            host,
            parentSessionId,
            status: "connected",
            reconnectNonce: 0,
          },
        ],
        activeTabId: tabId,
      };
    }),
  openDbTab: (dbConfig) =>
    set((state) => {
      const tabId = crypto.randomUUID();
      return {
        tabs: [
          ...state.tabs,
          {
            tabId,
            kind: "db",
            title: dbConfig.name,
            dbConfig,
            status: "connecting",
            reconnectNonce: 0,
          },
        ],
        activeTabId: tabId,
      };
    }),
  duplicateTab: (tabId) =>
    set((state) => {
      const idx = state.tabs.findIndex((t) => t.tabId === tabId);
      if (idx === -1) return state;
      const src = state.tabs[idx];
      const nextId = crypto.randomUUID();
      const copy: TerminalTab = {
        ...src,
        tabId: nextId,
        sessionId: undefined,
        status: "connecting",
        error: undefined,
        reconnectNonce: 0,
      };
      const nextTabs = [...state.tabs];
      nextTabs.splice(idx + 1, 0, copy);
      return { tabs: nextTabs, activeTabId: nextId };
    }),
  disconnectTab: (tabId) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.tabId === tabId
          ? { ...t, status: "closed", sessionId: undefined, error: undefined }
          : t
      ),
    })),
  reconnectTab: (tabId) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.tabId === tabId
          ? {
              ...t,
              status: "connecting",
              sessionId: undefined,
              error: undefined,
              reconnectNonce: t.reconnectNonce + 1,
            }
          : t
      ),
    })),
  reconnectAllTabs: () =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.status === "closed" || t.status === "error"
          ? {
              ...t,
              status: "connecting",
              sessionId: undefined,
              error: undefined,
              reconnectNonce: t.reconnectNonce + 1,
            }
          : t
      ),
    })),
  updateTab: (tabId, patch) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.tabId === tabId ? { ...t, ...patch } : t)),
    })),
  closeTab: (tabId) =>
    set((state) => {
      const nextTabs = state.tabs.filter((t) => t.tabId !== tabId);
      const nextActive =
        state.activeTabId === tabId
          ? nextTabs[nextTabs.length - 1]?.tabId ?? null
          : state.activeTabId;
      return { tabs: nextTabs, activeTabId: nextActive };
    }),
  closeOtherTabs: (tabId) =>
    set((state) => ({
      tabs: state.tabs.filter((t) => t.tabId === tabId),
      activeTabId: tabId,
    })),
  closeAllTabs: () => set({ tabs: [], activeTabId: null }),
  setActiveTab: (tabId) => set({ activeTabId: tabId }),
  toggleBottom: () => set((state) => ({ bottomOpen: !state.bottomOpen })),
  setBottomTab: (bottomTab) => set({ bottomTab, bottomOpen: true }),
  jumpToSftpPath: (hostId, path) =>
    set((state) => {
      const sshTab =
        state.tabs.find(
          (t) =>
            t.kind === "ssh" &&
            t.host?.id === hostId &&
            t.status === "connected"
        ) ?? state.tabs.find((t) => t.kind === "ssh" && t.host?.id === hostId);
      return {
        activeTabId: sshTab ? sshTab.tabId : state.activeTabId,
        bottomOpen: true,
        bottomTab: "sftp",
        sftpJumpRequest: { path, nonce: Date.now() },
      };
    }),
}));
