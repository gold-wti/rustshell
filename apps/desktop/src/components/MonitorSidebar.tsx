import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Copy, X } from "lucide-react";
import {
  monitorSample,
  monitorSystemInfo,
  ServerMetrics,
  SystemInfo,
} from "../api/tauri";

interface Props {
  sessionId: string;
  hostIp: string;
}

interface NetPoint {
  tx: number;
  rx: number;
}

const HISTORY_LEN = 40;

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

export function MonitorSidebar({ sessionId, hostIp }: Props) {
  const [metrics, setMetrics] = useState<ServerMetrics | null>(null);
  const [sortBy, setSortBy] = useState<"cpu" | "mem">("cpu");
  const [selectedIfaces, setSelectedIfaces] = useState<string[]>([]);
  const [ifaceMenuOpen, setIfaceMenuOpen] = useState(false);
  const [netHistory, setNetHistory] = useState<Record<string, NetPoint[]>>({});
  const [rttHistory, setRttHistory] = useState<number[]>([]);
  const [copied, setCopied] = useState(false);
  const [sysInfo, setSysInfo] = useState<SystemInfo | null>(null);
  const [sysInfoOpen, setSysInfoOpen] = useState(false);
  const [sysInfoLoading, setSysInfoLoading] = useState(false);
  const inFlightRef = useRef(false);

  // 切换会话时重置历史数据
  useEffect(() => {
    setMetrics(null);
    setSelectedIfaces([]);
    setNetHistory({});
    setRttHistory([]);
    setSysInfo(null);
    setSysInfoOpen(false);
  }, [sessionId]);

  // 每 2 秒采样一次（串行保护避免高延迟时请求堆积）
  useEffect(() => {
    let active = true;

    const tick = async () => {
      if (!active || inFlightRef.current) return;
      inFlightRef.current = true;
      try {
        const data = await monitorSample(sessionId);
        if (!active) return;
        setMetrics(data);

        setSelectedIfaces((prev) => {
          if (prev.length > 0) return prev;
          return data.interfaces[0] ? [data.interfaces[0].name] : [];
        });

        setNetHistory((prev) => {
          const next = { ...prev };
          for (const iface of data.interfaces) {
            const arr = next[iface.name] ? [...next[iface.name]] : [];
            arr.push({ tx: iface.tx_bytes_per_sec, rx: iface.rx_bytes_per_sec });
            if (arr.length > HISTORY_LEN) arr.shift();
            next[iface.name] = arr;
          }
          return next;
        });

        setRttHistory((prev) => {
          const next = [...prev, data.rtt_ms];
          if (next.length > HISTORY_LEN) next.shift();
          return next;
        });
      } catch {
        // 忽略偶发采样超时
      } finally {
        inFlightRef.current = false;
      }
    };

    tick();
    const timer = window.setInterval(tick, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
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
    setSysInfoLoading(true);
    try {
      const info = await monitorSystemInfo(sessionId);
      setSysInfo(info);
    } finally {
      setSysInfoLoading(false);
    }
  };

  const toggleIface = (name: string) => {
    setSelectedIfaces((prev) => {
      if (prev.includes(name)) {
        return prev.length > 1 ? prev.filter((i) => i !== name) : prev;
      }
      return [...prev, name];
    });
  };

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
  const swapPct =
    metrics && metrics.swap_total_kb > 0
      ? Math.round((metrics.swap_used_kb / metrics.swap_total_kb) * 100)
      : 0;
  const cpuPct = metrics ? Math.round(metrics.cpu_percent) : 0;
  const rootDisk = useMemo(() => {
    if (!metrics || metrics.disks.length === 0) return null;
    return (
      metrics.disks.find((d) => d.mount === "/") ?? metrics.disks[0] ?? null
    );
  }, [metrics]);
  const rootDiskUsedKb = rootDisk
    ? Math.max(0, rootDisk.total_kb - rootDisk.avail_kb)
    : 0;
  const rootDiskPct =
    rootDisk && rootDisk.total_kb > 0
      ? Math.round((rootDiskUsedKb / rootDisk.total_kb) * 100)
      : 0;

  return (
    <div className="flex flex-1 flex-col overflow-hidden text-[11px] text-zinc-200">
      {/* 1. IP & 系统信息 & 运行时间/负载 */}
      <div className="space-y-1.5 border-b border-zinc-800 px-2.5 py-2">
        <div className="flex items-center justify-between gap-1">
          <span className="truncate font-mono text-zinc-200">
            <span className="text-zinc-500">IP </span>
            {hostIp}
          </span>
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

        <button
          onClick={handleOpenSysInfo}
          className="w-full rounded border border-zinc-700/80 bg-zinc-800/70 py-1 text-center text-xs text-zinc-200 hover:bg-zinc-800"
        >
          系统信息
        </button>

        <div className="space-y-0.5 pt-0.5 text-zinc-400">
          <div>
            运行{" "}
            <span className="text-zinc-200">
              {metrics ? formatUptime(metrics.uptime_secs) : "--"}
            </span>
          </div>
          <div>
            负载{" "}
            <span className="font-mono text-zinc-200">
              {metrics
                ? metrics.load_avg.map((v) => v.toFixed(2)).join(", ")
                : "--, --, --"}
            </span>
          </div>
        </div>

        {/* 2. CPU / 内存 / 交换 进度条 */}
        <div className="space-y-1 pt-1">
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

          <div className="flex items-center gap-1.5">
            <span className="w-7 shrink-0 text-zinc-400">内存</span>
            <div className="relative h-4 flex-1 overflow-hidden rounded-xs bg-zinc-950 border border-zinc-800">
              <div
                className={`h-full transition-all duration-300 ${barColor(memPct)}`}
                style={{ width: `${Math.min(memPct, 100)}%` }}
              />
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

          <div
            className="flex items-center gap-1.5"
            title={
              rootDisk
                ? `根分区 ${rootDisk.mount}（可用 ${formatKb(rootDisk.avail_kb)}）`
                : "根分区磁盘占用"
            }
          >
            <span className="w-7 shrink-0 text-zinc-400">磁盘</span>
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
