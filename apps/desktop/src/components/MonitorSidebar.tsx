import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookText,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  HostConfig,
  monitorSample,
  monitorSystemInfo,
  updateHostNotes,
} from "../api/tauri";
import { useAppStore } from "../stores/appStore";
import {
  EMPTY_SESSION_MONITOR,
  MONITOR_HISTORY_LEN,
  MONITOR_SAMPLE_INTERVAL_MS,
  NetPoint,
  useMonitorStore,
} from "../stores/monitorStore";

interface Props {
  sessionId: string;
  hostId: string;
  hostName: string;
  hostIp: string;
  hostNotes?: string | null;
  onNotesSaved?: (updated: HostConfig) => void;
}

const HISTORY_LEN = MONITOR_HISTORY_LEN;
const inFlightSessions = new Set<string>();

function formatKb(kb: number): string {
  if (kb === 0) return "0";
  if (kb < 1024) return `${kb}K`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)}M`;
  const gb = mb / 1024;
  return `${gb >= 100 ? gb.toFixed(0) : gb.toFixed(1)}G`;
}

function formatRate(bps: number): string {
  if (bps < 1024) return `${bps}B`;
  const kb = bps / 1024;
  if (kb < 1024) return `${kb >= 10 ? kb.toFixed(0) : kb.toFixed(1)}K`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)}M`;
}

function formatUptime(secs: number): string {
  const days = Math.floor(secs / 86400);
  if (days > 0) return `${days} 天`;
  const hours = Math.floor(secs / 3600);
  if (hours > 0) return `${hours} 小时`;
  const mins = Math.floor(secs / 60);
  return `${mins} 分钟`;
}

function barColor(pct: number): string {
  if (pct >= 80) return "bg-red-500/80";
  if (pct >= 40) return "bg-orange-400/80";
  return "bg-emerald-500/80";
}

export function MonitorSidebar({
  sessionId,
  hostId,
  hostName,
  hostIp,
  hostNotes,
  onNotesSaved,
}: Props) {
  const sessionState = useMonitorStore(
    (s) => s.sessions[sessionId] ?? EMPTY_SESSION_MONITOR
  );
  const setSessionSortBy = useMonitorStore((s) => s.setSortBy);
  const toggleSessionIface = useMonitorStore((s) => s.toggleIface);
  const setSessionSysInfo = useMonitorStore((s) => s.setSysInfo);

  const { metrics, sortBy, selectedIfaces, netHistory, rttHistory, sysInfo } =
    sessionState;

  const [ifaceMenuOpen, setIfaceMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [disksOpen, setDisksOpen] = useState(false);
  const [sysInfoOpen, setSysInfoOpen] = useState(false);
  const [sysInfoLoading, setSysInfoLoading] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveDraft, setArchiveDraft] = useState("");
  const [archiveSaving, setArchiveSaving] = useState(false);

  // 切换会话时仅关闭临时浮层，保留该会话已采集的监控数据与历史曲线
  useEffect(() => {
    setIfaceMenuOpen(false);
    setCopied(false);
    setDisksOpen(false);
    setSysInfoOpen(false);
    setSysInfoLoading(false);
    setArchiveOpen(false);
  }, [sessionId]);

  const handleOpenArchive = () => {
    setArchiveDraft(hostNotes ?? "");
    setArchiveOpen(true);
  };

  const handleSaveArchive = async () => {
    setArchiveSaving(true);
    try {
      const updated = await updateHostNotes(
        hostId,
        archiveDraft.trim() ? archiveDraft.trim() : null
      );
      onNotesSaved?.(updated);
      setArchiveOpen(false);
    } finally {
      setArchiveSaving(false);
    }
  };

  // 每 2 秒采样一次（按会话独立串行保护，切换标签时复用缓存数据并平滑续采）
  useEffect(() => {
    let active = true;
    let delayTimer: number | undefined;
    let intervalTimer: number | undefined;

    const tick = async () => {
      if (!active || inFlightSessions.has(sessionId)) return;
      inFlightSessions.add(sessionId);
      try {
        const data = await monitorSample(sessionId);
        const stillConnected = useAppStore
          .getState()
          .tabs.some(
            (t) =>
              t.sessionId === sessionId &&
              t.status !== "closed" &&
              t.status !== "error"
          );
        if (stillConnected) {
          useMonitorStore.getState().recordSample(sessionId, data);
        }
      } catch {
        // 忽略偶发采样超时
      } finally {
        inFlightSessions.delete(sessionId);
      }
    };

    const cached = useMonitorStore.getState().sessions[sessionId];
    const elapsed = cached?.lastSampledAt
      ? Date.now() - cached.lastSampledAt
      : MONITOR_SAMPLE_INTERVAL_MS;
    const initialDelay =
      cached?.metrics && elapsed < MONITOR_SAMPLE_INTERVAL_MS
        ? MONITOR_SAMPLE_INTERVAL_MS - elapsed
        : 0;

    if (initialDelay === 0) {
      tick();
      intervalTimer = window.setInterval(tick, MONITOR_SAMPLE_INTERVAL_MS);
    } else {
      delayTimer = window.setTimeout(() => {
        if (!active) return;
        tick();
        intervalTimer = window.setInterval(tick, MONITOR_SAMPLE_INTERVAL_MS);
      }, initialDelay);
    }

    return () => {
      active = false;
      if (delayTimer !== undefined) window.clearTimeout(delayTimer);
      if (intervalTimer !== undefined) window.clearInterval(intervalTimer);
    };
  }, [sessionId]);

  const handleCopyIp = async () => {
    try {
      await navigator.clipboard.writeText(hostIp);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleOpenSysInfo = async () => {
    setSysInfoOpen(true);
    if (sysInfo) return;
    const targetSessionId = sessionId;
    setSysInfoLoading(true);
    try {
      const info = await monitorSystemInfo(targetSessionId);
      setSessionSysInfo(targetSessionId, info);
    } finally {
      setSysInfoLoading(false);
    }
  };

  const setSortBy = (next: "cpu" | "mem") => setSessionSortBy(sessionId, next);

  const toggleIface = (name: string) => toggleSessionIface(sessionId, name);

  const sortedProcesses = useMemo(() => {
    if (!metrics) return [];
    const list = [...metrics.processes];
    if (sortBy === "mem") {
      list.sort((a, b) => b.rss_kb - a.rss_kb);
    } else {
      list.sort((a, b) => b.cpu_percent - a.cpu_percent);
    }
    return list.slice(0, 5);
  }, [metrics, sortBy]);

  // 合并所选网卡的实时速率与历史走势（支持多网卡同时监控）
  const activeIfaces = useMemo(() => {
    if (!metrics) return [];
    return metrics.interfaces.filter((i) => selectedIfaces.includes(i.name));
  }, [metrics, selectedIfaces]);

  const totalTx = activeIfaces.reduce((s, i) => s + i.tx_bytes_per_sec, 0);
  const totalRx = activeIfaces.reduce((s, i) => s + i.rx_bytes_per_sec, 0);

  const combinedNetSeries = useMemo(() => {
    const out: NetPoint[] = [];
    for (let idx = 0; idx < HISTORY_LEN; idx++) {
      let tx = 0;
      let rx = 0;
      for (const name of selectedIfaces) {
        const arr = netHistory[name] || [];
        const offset = HISTORY_LEN - arr.length;
        const p = idx >= offset ? arr[idx - offset] : undefined;
        if (p) {
          tx += p.tx;
          rx += p.rx;
        }
      }
      out.push({ tx, rx });
    }
    return out;
  }, [netHistory, selectedIfaces]);

  const netMax = useMemo(() => {
    const m = combinedNetSeries.reduce(
      (acc, p) => Math.max(acc, p.tx, p.rx),
      1024
    );
    return Math.ceil(m * 1.15);
  }, [combinedNetSeries]);

  const rttMax = useMemo(() => {
    const m = rttHistory.reduce((acc, v) => Math.max(acc, v), 10);
    return Math.ceil(m * 1.2);
  }, [rttHistory]);

  const memPct =
    metrics && metrics.mem_total_kb > 0
      ? Math.round((metrics.mem_used_kb / metrics.mem_total_kb) * 100)
      : 0;
  const memCachePct =
    metrics && metrics.mem_total_kb > 0
      ? Math.min(
          100 - Math.min(memPct, 100),
          Math.round((metrics.mem_cache_kb / metrics.mem_total_kb) * 100)
        )
      : 0;
  const swapPct =
    metrics && metrics.swap_total_kb > 0
      ? Math.round((metrics.swap_used_kb / metrics.swap_total_kb) * 100)
      : 0;
  const cpuPct = metrics ? Math.round(metrics.cpu_percent) : 0;

  // 过滤虚拟/系统噪音挂载点，保留真实磁盘分区
  const realDisks = useMemo(() => {
    if (!metrics) return [];
    return metrics.disks.filter(
      (d) =>
        !d.mount.startsWith("/snap") &&
        !d.mount.startsWith("/run") &&
        !d.mount.startsWith("/dev") &&
        !d.mount.startsWith("/sys") &&
        !d.mount.startsWith("/proc")
    );
  }, [metrics]);

  const rootDisk = useMemo(() => {
    if (realDisks.length === 0) return null;
    return realDisks.find((d) => d.mount === "/") ?? realDisks[0] ?? null;
  }, [realDisks]);

  const rootDiskUsedKb = rootDisk
    ? Math.max(0, rootDisk.total_kb - rootDisk.avail_kb)
    : 0;
  const rootDiskPct =
    rootDisk && rootDisk.total_kb > 0
      ? Math.round((rootDiskUsedKb / rootDisk.total_kb) * 100)
      : 0;

  // 自动异常检测（用于顶部异常提醒条 + 一键复制 AI 诊断上下文）
  const alerts = useMemo(() => {
    if (!metrics) return [] as string[];
    const list: string[] = [];
    if (metrics.cpu_percent >= 85) {
      list.push(`CPU ${Math.round(metrics.cpu_percent)}%`);
    }
    if (metrics.cpu_iowait_percent >= 20) {
      list.push(`IO等待 ${Math.round(metrics.cpu_iowait_percent)}%`);
    }
    if (metrics.cpu_steal_percent >= 15) {
      list.push(`Steal ${Math.round(metrics.cpu_steal_percent)}%`);
    }
    if (metrics.cpu_cores > 0 && metrics.load_avg[0] > metrics.cpu_cores * 1.5) {
      list.push(`高负载 ${metrics.load_avg[0].toFixed(1)}/${metrics.cpu_cores}核`);
    }
    if (memPct >= 85) {
      list.push(`内存 ${memPct}%`);
    }
    for (const d of realDisks) {
      const used = Math.max(0, d.total_kb - d.avail_kb);
      const pct = d.total_kb > 0 ? Math.round((used / d.total_kb) * 100) : 0;
      if (pct >= 85) list.push(`磁盘 ${d.mount} ${pct}%`);
      if ((d.inode_percent ?? 0) >= 85) {
        list.push(`Inode ${d.mount} ${d.inode_percent}%`);
      }
    }
    if (metrics.tcp.close_wait >= 20) {
      list.push(`CW ${metrics.tcp.close_wait}`);
    }
    return list;
  }, [metrics, memPct, realDisks]);

  return (
    <div className="flex flex-1 flex-col overflow-hidden text-[11px] text-zinc-200">
      {/* 1. IP & 系统信息 & 运行时间/负载 */}
      <div className="space-y-1.5 border-b border-zinc-800 px-2.5 py-2">
        <div className="flex items-center justify-between gap-1">
          <div className="flex min-w-0 items-center gap-1">
            <span className="truncate font-mono text-zinc-200">
              <span className="text-zinc-500">IP </span>
              {hostIp}
            </span>
            {metrics?.kex_algorithm && (
              <span
                title={
                  metrics.post_quantum
                    ? `已启用抗量子混合密钥交换：${metrics.kex_algorithm}`
                    : `经典密钥交换（服务器不支持抗量子）：${metrics.kex_algorithm}`
                }
                className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.2 font-mono text-[9px] font-medium ${
                  metrics.post_quantum
                    ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border border-zinc-700 bg-zinc-800/80 text-zinc-400"
                }`}
              >
                {metrics.post_quantum && (
                  <ShieldCheck className="h-2.5 w-2.5 text-emerald-400" />
                )}
                <span>{metrics.post_quantum ? "PQ" : "SSH"}</span>
              </span>
            )}
          </div>
          <button
            onClick={handleCopyIp}
            className="flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span className="text-emerald-400">已复制</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>复制</span>
              </>
            )}
          </button>
        </div>

        <div className="flex gap-1.5">
          <button
            onClick={handleOpenSysInfo}
            className="flex-1 rounded border border-zinc-700/80 bg-zinc-800/70 py-1 text-center text-xs text-zinc-200 hover:bg-zinc-800"
          >
            系统信息
          </button>
          <button
            onClick={handleOpenArchive}
            title="查看或编辑主机档案（项目路径 / 架构 / AI 运维记录）"
            className="relative flex flex-1 items-center justify-center gap-1 rounded border border-zinc-700/80 bg-zinc-800/70 py-1 text-center text-xs text-zinc-200 hover:bg-zinc-800"
          >
            <BookText className="h-3 w-3 text-sky-400" />
            <span>主机档案</span>
            {hostNotes && hostNotes.trim().length > 0 && (
              <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
            )}
          </button>
        </div>

        {/* 异常告警条（仅检测到高水位/异常时显示） */}
        {alerts.length > 0 && (
          <div className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-300">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1 leading-tight">
              {alerts.join(" · ")}
            </div>
          </div>
        )}

        <div className="space-y-0.5 pt-0.5 text-zinc-400">
          <div className="flex items-center justify-between">
            <span>
              运行{" "}
              <span className="text-zinc-200">
                {metrics ? formatUptime(metrics.uptime_secs) : "--"}
              </span>
            </span>
            {metrics && (
              <span className="font-mono text-[10px] text-zinc-500">
                {metrics.cpu_cores} 核
              </span>
            )}
          </div>
          <div>
            负载{" "}
            <span
              className={`font-mono ${
                metrics &&
                metrics.cpu_cores > 0 &&
                metrics.load_avg[0] > metrics.cpu_cores * 1.5
                  ? "text-red-400"
                  : metrics &&
                    metrics.cpu_cores > 0 &&
                    metrics.load_avg[0] > metrics.cpu_cores
                  ? "text-amber-400"
                  : "text-zinc-200"
              }`}
            >
              {metrics
                ? metrics.load_avg.map((v) => v.toFixed(2)).join(", ")
                : "--, --, --"}
            </span>
          </div>
        </div>

        {/* 2. CPU / 内存(含缓存) / 交换 / 磁盘(含Inode与IO) */}
        <div className="space-y-1 pt-1">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="w-7 shrink-0 text-zinc-400">CPU</span>
              <div className="relative h-4 flex-1 overflow-hidden rounded-xs bg-zinc-950 border border-zinc-800">
                <div
                  className={`h-full transition-all duration-300 ${barColor(cpuPct)}`}
                  style={{ width: `${Math.min(cpuPct, 100)}%` }}
                />
                <span className="absolute inset-y-0 left-1.5 flex items-center font-mono text-[10px] text-zinc-100">
                  {cpuPct}%
                </span>
              </div>
            </div>
            {metrics && (
              <div className="mt-0.5 flex items-center justify-between pl-8.5 font-mono text-[9px] text-zinc-500">
                <span>usr {metrics.cpu_user_percent.toFixed(0)}%</span>
                <span>sys {metrics.cpu_sys_percent.toFixed(0)}%</span>
                <span
                  className={
                    metrics.cpu_iowait_percent >= 20
                      ? "text-red-400"
                      : metrics.cpu_iowait_percent >= 10
                      ? "text-amber-400"
                      : ""
                  }
                >
                  io {metrics.cpu_iowait_percent.toFixed(0)}%
                </span>
                <span
                  className={
                    metrics.cpu_steal_percent >= 15
                      ? "text-red-400"
                      : metrics.cpu_steal_percent >= 8
                      ? "text-amber-400"
                      : ""
                  }
                >
                  st {metrics.cpu_steal_percent.toFixed(0)}%
                </span>
              </div>
            )}
          </div>

          <div
            className="flex items-center gap-1.5"
            title={
              metrics
                ? `已用 ${formatKb(metrics.mem_used_kb)} / 缓存 ${formatKb(metrics.mem_cache_kb)} / 总计 ${formatKb(metrics.mem_total_kb)}`
                : "内存占用"
            }
          >
            <span className="w-7 shrink-0 text-zinc-400">内存</span>
            <div className="relative h-4 flex-1 overflow-hidden rounded-xs bg-zinc-950 border border-zinc-800">
              <div className="flex h-full w-full">
                <div
                  className={`h-full transition-all duration-300 ${barColor(memPct)}`}
                  style={{ width: `${Math.min(memPct, 100)}%` }}
                />
                {memCachePct > 0 && (
                  <div
                    className="h-full bg-sky-500/35 transition-all duration-300"
                    style={{ width: `${memCachePct}%` }}
                  />
                )}
              </div>
              <span className="absolute inset-y-0 left-1.5 flex items-center font-mono text-[10px] text-zinc-100">
                {memPct}%
              </span>
              <span className="absolute inset-y-0 right-1.5 flex items-center font-mono text-[10px] text-zinc-300">
                {metrics
                  ? `${formatKb(metrics.mem_used_kb)}/${formatKb(metrics.mem_total_kb)}`
                  : "--"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="w-7 shrink-0 text-zinc-400">交换</span>
            <div className="relative h-4 flex-1 overflow-hidden rounded-xs bg-zinc-950 border border-zinc-800">
              <div
                className={`h-full transition-all duration-300 ${barColor(swapPct)}`}
                style={{ width: `${Math.min(swapPct, 100)}%` }}
              />
              <span className="absolute inset-y-0 left-1.5 flex items-center font-mono text-[10px] text-zinc-100">
                {swapPct}%
              </span>
              <span className="absolute inset-y-0 right-1.5 flex items-center font-mono text-[10px] text-zinc-300">
                {metrics
                  ? `${formatKb(metrics.swap_used_kb)}/${formatKb(metrics.swap_total_kb)}`
                  : "0/0"}
              </span>
            </div>
          </div>

          <div>
            <div
              onClick={() => realDisks.length > 0 && setDisksOpen((v) => !v)}
              className={`flex items-center gap-1.5 ${
                realDisks.length > 0 ? "cursor-pointer" : ""
              }`}
              title={
                rootDisk
                  ? `点击展开全部分区 · 根分区 ${rootDisk.mount}（可用 ${formatKb(rootDisk.avail_kb)}${rootDisk.inode_percent != null ? `，Inode ${rootDisk.inode_percent}%` : ""}）`
                  : "根分区磁盘占用"
              }
            >
              <span className="flex w-7 shrink-0 items-center text-zinc-400">
                <span>磁盘</span>
                {realDisks.length > 1 &&
                  (disksOpen ? (
                    <ChevronDown className="h-2.5 w-2.5 text-zinc-500" />
                  ) : (
                    <ChevronRight className="h-2.5 w-2.5 text-zinc-500" />
                  ))}
              </span>
              <div className="relative h-4 flex-1 overflow-hidden rounded-xs bg-zinc-950 border border-zinc-800">
                <div
                  className={`h-full transition-all duration-300 ${barColor(rootDiskPct)}`}
                  style={{ width: `${Math.min(rootDiskPct, 100)}%` }}
                />
                <span className="absolute inset-y-0 left-1.5 flex items-center font-mono text-[10px] text-zinc-100">
                  {rootDiskPct}%
                </span>
                <span className="absolute inset-y-0 right-1.5 flex items-center font-mono text-[10px] text-zinc-300">
                  {rootDisk
                    ? `${formatKb(rootDiskUsedKb)}/${formatKb(rootDisk.total_kb)}`
                    : "--"}
                </span>
              </div>
            </div>

            {metrics && (
              <div className="mt-0.5 flex items-center justify-between pl-8.5 font-mono text-[9px] text-zinc-500">
                <span>
                  IO{" "}
                  <span className="text-sky-400/90">
                    R {formatRate(metrics.disk_read_bytes_per_sec)}
                  </span>{" "}
                  <span className="text-amber-400/90">
                    W {formatRate(metrics.disk_write_bytes_per_sec)}
                  </span>
                </span>
                {rootDisk?.inode_percent != null && (
                  <span
                    className={
                      rootDisk.inode_percent >= 85
                        ? "text-red-400"
                        : rootDisk.inode_percent >= 70
                        ? "text-amber-400"
                        : ""
                    }
                  >
                    Inode {rootDisk.inode_percent}%
                  </span>
                )}
              </div>
            )}

            {/* 展开全部分区（含 Inode %） */}
            {disksOpen && realDisks.length > 0 && (
              <div className="mt-1.5 space-y-1 rounded border border-zinc-800 bg-zinc-950/70 p-1.5 font-mono text-[9px]">
                {realDisks.map((d) => {
                  const used = Math.max(0, d.total_kb - d.avail_kb);
                  const pct =
                    d.total_kb > 0 ? Math.round((used / d.total_kb) * 100) : 0;
                  return (
                    <div key={d.mount} className="space-y-0.5">
                      <div className="flex items-center justify-between gap-1 text-zinc-300">
                        <span className="truncate" title={d.mount}>
                          {d.mount}
                        </span>
                        <span className="shrink-0 text-zinc-400">
                          {formatKb(used)}/{formatKb(d.total_kb)} ({pct}%)
                          {d.inode_percent != null ? ` i${d.inode_percent}%` : ""}
                        </span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800">
                        <div
                          className={`h-full ${barColor(pct)}`}
                          style={{ width: `${Math.min(pct, 100)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3. Top 进程微表格 */}
      <div className="border-b border-zinc-800">
        <div className="grid grid-cols-[54px_42px_1fr] bg-sky-600/80 text-[10px] font-medium text-white">
          <button
            onClick={() => setSortBy("mem")}
            className={`px-1.5 py-0.5 text-left ${
              sortBy === "mem" ? "bg-orange-500/90" : "hover:bg-sky-500/80"
            }`}
          >
            内存
          </button>
          <button
            onClick={() => setSortBy("cpu")}
            className={`px-1.5 py-0.5 text-right ${
              sortBy === "cpu" ? "bg-orange-500/90" : "hover:bg-sky-500/80"
            }`}
          >
            CPU
          </button>
          <div className="px-1.5 py-0.5">命令</div>
        </div>
        <div className="divide-y divide-zinc-800/60 bg-zinc-950/60">
          {sortedProcesses.length === 0 ? (
            <div className="py-3 text-center text-[10px] text-zinc-500">
              采集进程中...
            </div>
          ) : (
            sortedProcesses.map((p, idx) => (
              <div
                key={`${p.command}-${idx}`}
                className="grid grid-cols-[54px_42px_1fr] items-center px-1.5 py-0.5 font-mono text-[10px] hover:bg-zinc-800/50"
              >
                <span className="truncate text-zinc-300">
                  {formatKb(p.rss_kb)}
                </span>
                <span className="text-right text-zinc-200">
                  {p.cpu_percent.toFixed(1)}
                </span>
                <span className="truncate pl-1.5 font-sans text-zinc-300">
                  {p.command}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 4. 网络实时速度（支持多网卡选择） */}
      <div className="relative border-b border-zinc-800 px-2.5 py-2">
        <div className="mb-1 flex items-center justify-between gap-1">
          <div className="flex items-center gap-2 font-mono text-[10px]">
            <span className="text-red-400">↑{formatRate(totalTx)}</span>
            <span className="text-emerald-400">↓{formatRate(totalRx)}</span>
          </div>

          <button
            onClick={() => setIfaceMenuOpen((v) => !v)}
            className="flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-zinc-300 hover:bg-zinc-800"
          >
            <span className="max-w-[76px] truncate">
              {selectedIfaces.length > 1
                ? `${selectedIfaces.length} 网卡`
                : selectedIfaces[0] || "eth0"}
            </span>
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>

        {/* 多网卡勾选下拉 */}
        {ifaceMenuOpen && metrics && (
          <div className="absolute right-2 top-7 z-20 w-44 rounded-md border border-zinc-700 bg-zinc-900 p-1 shadow-xl">
            <div className="px-1.5 py-1 text-[10px] text-zinc-500">
              可多选同时监控接口
            </div>
            {metrics.interfaces.map((iface) => {
              const checked = selectedIfaces.includes(iface.name);
              return (
                <button
                  key={iface.name}
                  onClick={() => toggleIface(iface.name)}
                  className="flex w-full items-center justify-between rounded px-1.5 py-1 text-left text-[11px] hover:bg-zinc-800"
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <span
                      className={`flex h-3 w-3 items-center justify-center rounded-xs border ${
                        checked
                          ? "border-sky-500 bg-sky-500 text-white"
                          : "border-zinc-600"
                      }`}
                    >
                      {checked && <Check className="h-2.5 w-2.5" />}
                    </span>
                    <span className="truncate font-mono">{iface.name}</span>
                  </span>
                  <span className="font-mono text-[10px] text-zinc-500">
                    ↓{formatRate(iface.rx_bytes_per_sec)}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* 网速柱状迷你图 */}
        <div className="flex items-stretch gap-1">
          <div className="flex w-9 shrink-0 flex-col justify-between text-right font-mono text-[9px] text-zinc-500">
            <span>{formatRate(netMax)}</span>
            <span>{formatRate(Math.round(netMax * 0.5))}</span>
            <span>0</span>
          </div>
          <svg
            viewBox={`0 0 ${HISTORY_LEN * 4} 48`}
            className="h-12 flex-1 rounded-xs bg-zinc-950/80 border border-zinc-800/80"
            preserveAspectRatio="none"
          >
            <line
              x1="0"
              y1="24"
              x2={HISTORY_LEN * 4}
              y2="24"
              stroke="#27272a"
              strokeDasharray="2 2"
              strokeWidth="0.8"
            />
            {combinedNetSeries.map((p, i) => {
              const txH = Math.max(0, (p.tx / netMax) * 46);
              const rxH = Math.max(0, (p.rx / netMax) * 46);
              const x = i * 4;
              return (
                <g key={i}>
                  {txH > 0.3 && (
                    <rect
                      x={x}
                      y={48 - txH}
                      width="1.6"
                      height={txH}
                      fill="#f87171"
                      opacity="0.85"
                    />
                  )}
                  {rxH > 0.3 && (
                    <rect
                      x={x + 1.8}
                      y={48 - rxH}
                      width="1.6"
                      height={rxH}
                      fill="#34d399"
                      opacity="0.85"
                    />
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        {/* 多网卡开启时逐接口展示当前速率 */}
        {activeIfaces.length > 1 && (
          <div className="mt-1 space-y-0.5 font-mono text-[10px] text-zinc-400">
            {activeIfaces.map((i) => (
              <div key={i.name} className="flex justify-between">
                <span className="truncate">{i.name}</span>
                <span>
                  <span className="text-red-400">
                    ↑{formatRate(i.tx_bytes_per_sec)}
                  </span>{" "}
                  <span className="text-emerald-400">
                    ↓{formatRate(i.rx_bytes_per_sec)}
                  </span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 5. 延迟 RTT 迷你图 */}
      <div className="border-b border-zinc-800 px-2.5 py-2">
        <div className="mb-1 flex items-center justify-between text-[10px]">
          <span className="font-mono text-sky-400">
            {metrics ? `${metrics.rtt_ms}ms` : "0ms"}
          </span>
          <span className="text-sky-400/80">SSH RTT</span>
        </div>
        <div className="flex items-stretch gap-1">
          <div className="flex w-9 shrink-0 flex-col justify-between text-right font-mono text-[9px] text-zinc-500">
            <span>{rttMax}</span>
            <span>{Math.round(rttMax / 2)}</span>
            <span>0</span>
          </div>
          <svg
            viewBox={`0 0 ${HISTORY_LEN * 4} 36`}
            className="h-9 flex-1 rounded-xs bg-zinc-950/80 border border-zinc-800/80"
            preserveAspectRatio="none"
          >
            <line
              x1="0"
              y1="18"
              x2={HISTORY_LEN * 4}
              y2="18"
              stroke="#27272a"
              strokeDasharray="2 2"
              strokeWidth="0.8"
            />
            {rttHistory.length > 1 && (
              <polyline
                fill="none"
                stroke="#38bdf8"
                strokeWidth="1.4"
                points={rttHistory
                  .map((v, i) => {
                    const offset = HISTORY_LEN - rttHistory.length;
                    const x = (offset + i) * 4 + 2;
                    const y = 35 - Math.min(34, (v / rttMax) * 34);
                    return `${x},${y}`;
                  })
                  .join(" ")}
              />
            )}
          </svg>
        </div>
      </div>

      {/* 6. TCP 连接状态 + 监听端口列表 */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-1 border-b border-zinc-800 bg-zinc-900/90 px-2 py-1 text-[10px]">
          <span className="font-medium text-zinc-400">TCP</span>
          <div className="flex items-center gap-2 font-mono">
            <span title="活跃连接 (ESTABLISHED)" className="text-emerald-400">
              活跃 {metrics?.tcp.established ?? 0}
            </span>
            <span title="等待关闭 (TIME_WAIT)" className="text-zinc-400">
              TW {metrics?.tcp.time_wait ?? 0}
            </span>
            <span title="监听端口数 (LISTEN)" className="text-sky-400">
              监听 {metrics?.tcp.listen ?? 0}
            </span>
            {(metrics?.tcp.close_wait ?? 0) > 0 && (
              <span title="可能存在连接泄漏 (CLOSE_WAIT)" className="text-red-400">
                CW {metrics?.tcp.close_wait}
              </span>
            )}
          </div>
        </div>
        <div className="grid grid-cols-[46px_1fr_64px] border-b border-zinc-800 bg-zinc-900/50 px-2 py-0.5 text-[10px] font-medium text-zinc-500">
          <span>端口</span>
          <span>进程</span>
          <span className="text-right">监听</span>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40">
          {!metrics ? (
            <div className="py-3 text-center text-[10px] text-zinc-500">
              采集端口中...
            </div>
          ) : metrics.listening_ports.length === 0 ? (
            <div className="py-3 text-center text-[10px] text-zinc-500">
              暂无监听端口
            </div>
          ) : (
            metrics.listening_ports.map((p) => {
              const isPublic = p.bind === "0.0.0.0" || p.bind === "*";
              return (
                <div
                  key={`${p.port}-${p.bind}`}
                  title={`${p.bind}:${p.port} (${p.process})`}
                  className="grid grid-cols-[46px_1fr_64px] items-center px-2 py-1 text-[10px] hover:bg-zinc-800/50"
                >
                  <span className="font-mono font-medium text-sky-400">
                    {p.port}
                  </span>
                  <span className="truncate pr-1 font-mono text-zinc-300">
                    {p.process}
                  </span>
                  <span
                    className={`truncate text-right font-mono ${
                      isPublic ? "text-amber-400/90" : "text-zinc-500"
                    }`}
                  >
                    {p.bind === "0.0.0.0" ? "全部" : p.bind === "127.0.0.1" ? "本地" : p.bind}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 主机档案弹窗（AI 运维记录 + 手动编辑） */}
      {archiveOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
          <div className="flex w-full max-w-lg flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
            <div className="flex h-11 items-center justify-between border-b border-zinc-800 px-4">
              <div className="flex items-center gap-2">
                <BookText className="h-4 w-4 text-sky-400" />
                <h3 className="text-sm font-semibold text-zinc-100">
                  主机档案 · {hostName}
                </h3>
              </div>
              <button
                onClick={() => setArchiveOpen(false)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2.5 p-4">
              <p className="text-[11px] leading-relaxed text-zinc-400">
                记录项目路径、服务架构、端口与运维禁忌。AI 每次体检或部署时会自动读取此档案，并在变更后通过{" "}
                <code className="text-sky-300">server(action:&quot;note&quot;)</code>{" "}
                追加记录；你也可以随时手动修改（全量加密存储）。
              </p>
              <textarea
                rows={10}
                value={archiveDraft}
                onChange={(e) => setArchiveDraft(e.target.value)}
                placeholder="例如：&#10;- 主站目录：/opt/web（Docker Compose）&#10;- Nginx 配置：/etc/nginx/conf.d/site.conf -> 127.0.0.1:3000&#10;- 禁忌：勿动 8080 端口（内部监控服务）"
                className="w-full resize-y rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-100 outline-none focus:border-sky-500"
              />
              <div className="flex items-center justify-between pt-1">
                <span className="font-mono text-[10px] text-zinc-500">
                  {archiveDraft.length} / 4000 字符
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setArchiveOpen(false)}
                    className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    取消
                  </button>
                  <button
                    disabled={archiveSaving}
                    onClick={handleSaveArchive}
                    className="flex items-center gap-1 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{archiveSaving ? "保存中..." : "保存档案"}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 系统信息弹窗 */}
      {sysInfoOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-2">
              <h3 className="text-sm font-semibold text-zinc-100">
                系统信息 · {hostIp}
              </h3>
              <button
                onClick={() => setSysInfoOpen(false)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {sysInfoLoading || !sysInfo ? (
              <div className="py-8 text-center text-xs text-zinc-400">
                正在读取远程系统信息...
              </div>
            ) : (
              <div className="space-y-2 text-xs">
                {[
                  ["主机名", sysInfo.hostname],
                  ["操作系统", sysInfo.os_name],
                  ["内核版本", sysInfo.kernel],
                  ["CPU 架构", sysInfo.arch],
                  ["CPU 型号", sysInfo.cpu_model || "-"],
                  ["CPU 核心数", `${sysInfo.cpu_cores} 核`],
                  ["总内存", formatKb(sysInfo.mem_total_kb)],
                  ["持续运行", formatUptime(sysInfo.uptime_secs)],
                ].map(([label, val]) => (
                  <div
                    key={label}
                    className="grid grid-cols-[84px_1fr] gap-2 border-b border-zinc-800/60 pb-1.5"
                  >
                    <span className="text-zinc-500">{label}</span>
                    <span className="break-all font-mono text-zinc-200">
                      {val}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
