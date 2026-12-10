import { create } from "zustand";
import { ServerMetrics, SystemInfo } from "../api/tauri";

export const MONITOR_HISTORY_LEN = 40;
export const MONITOR_SAMPLE_INTERVAL_MS = 2000;

export interface NetPoint {
  tx: number;
  rx: number;
}

export interface SessionMonitorState {
  metrics: ServerMetrics | null;
  sortBy: "cpu" | "mem";
  selectedIfaces: string[];
  netHistory: Record<string, NetPoint[]>;
  rttHistory: number[];
  sysInfo: SystemInfo | null;
  lastSampledAt: number;
}

export const EMPTY_SESSION_MONITOR: SessionMonitorState = {
  metrics: null,
  sortBy: "cpu",
  selectedIfaces: [],
  netHistory: {},
  rttHistory: [],
  sysInfo: null,
  lastSampledAt: 0,
};

interface MonitorStore {
  sessions: Record<string, SessionMonitorState>;
  recordSample: (sessionId: string, data: ServerMetrics) => void;
  setSortBy: (sessionId: string, sortBy: "cpu" | "mem") => void;
  toggleIface: (sessionId: string, ifaceName: string) => void;
  setSysInfo: (sessionId: string, info: SystemInfo) => void;
  pruneSessions: (activeSessionIds: Set<string>) => void;
}

export const useMonitorStore = create<MonitorStore>((set) => ({
  sessions: {},

  recordSample: (sessionId, data) =>
    set((state) => {
      const prev = state.sessions[sessionId] ?? EMPTY_SESSION_MONITOR;

      const selectedIfaces =
        prev.selectedIfaces.length > 0
          ? prev.selectedIfaces
          : data.interfaces[0]
          ? [data.interfaces[0].name]
          : [];

      const netHistory = { ...prev.netHistory };
      for (const iface of data.interfaces) {
        const arr = netHistory[iface.name] ? [...netHistory[iface.name]] : [];
        arr.push({ tx: iface.tx_bytes_per_sec, rx: iface.rx_bytes_per_sec });
        if (arr.length > MONITOR_HISTORY_LEN) arr.shift();
        netHistory[iface.name] = arr;
      }

      const rttHistory = [...prev.rttHistory, data.rtt_ms];
      if (rttHistory.length > MONITOR_HISTORY_LEN) rttHistory.shift();

      return {
        sessions: {
          ...state.sessions,
          [sessionId]: {
            ...prev,
            metrics: data,
            selectedIfaces,
            netHistory,
            rttHistory,
            lastSampledAt: Date.now(),
          },
        },
      };
    }),

  setSortBy: (sessionId, sortBy) =>
    set((state) => {
      const prev = state.sessions[sessionId] ?? EMPTY_SESSION_MONITOR;
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: { ...prev, sortBy },
        },
      };
    }),

  toggleIface: (sessionId, ifaceName) =>
    set((state) => {
      const prev = state.sessions[sessionId] ?? EMPTY_SESSION_MONITOR;
      const selectedIfaces = prev.selectedIfaces.includes(ifaceName)
        ? prev.selectedIfaces.length > 1
          ? prev.selectedIfaces.filter((i) => i !== ifaceName)
          : prev.selectedIfaces
        : [...prev.selectedIfaces, ifaceName];
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: { ...prev, selectedIfaces },
        },
      };
    }),

  setSysInfo: (sessionId, info) =>
    set((state) => {
      const prev = state.sessions[sessionId] ?? EMPTY_SESSION_MONITOR;
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: { ...prev, sysInfo: info },
        },
      };
    }),

  pruneSessions: (activeSessionIds) =>
    set((state) => {
      const keys = Object.keys(state.sessions);
      if (keys.every((k) => activeSessionIds.has(k))) {
        return state;
      }
      const next: Record<string, SessionMonitorState> = {};
      for (const k of keys) {
        if (activeSessionIds.has(k)) {
          next[k] = state.sessions[k];
        }
      }
      return { sessions: next };
    }),
}));
