import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Power,
  Settings2,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  mcpClearLogs,
  mcpGetState,
  mcpStart,
  McpStateSnapshot,
} from "../api/tauri";

interface Props {
  activeHostName?: string;
  activeHostIp?: string;
  onOpenSettings: () => void;
  onRunningChange?: (running: boolean) => void;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function AiActivityPanel({
  activeHostName,
  activeHostIp,
  onOpenSettings,
  onRunningChange,
}: Props) {
  const [snap, setSnap] = useState<McpStateSnapshot | null>(null);
  const [filterMode, setFilterMode] = useState<"all" | "current">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const fetchState = useCallback(async () => {
    try {
      const s = await mcpGetState();
      setSnap(s);
      onRunningChange?.(s.running);
    } catch {
      // ignore in browser preview / locked state
    }
  }, [onRunningChange]);

  useEffect(() => {
    fetchState();
    let unlisten: (() => void) | undefined;
    listen("mcp-updated", () => {
      fetchState();
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    // 低频兜底同步，确保状态一致
    const timer = window.setInterval(fetchState, 5000);
    return () => {
      unlisten?.();
      window.clearInterval(timer);
    };
  }, [fetchState]);

  const handleStartMcp = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const updated = await mcpStart();
      setSnap(updated);
      onRunningChange?.(updated.running);
    } catch (err) {
      setStartError(String(err));
    } finally {
      setStarting(false);
    }
  };

  const handleClear = async () => {
    try {
      const updated = await mcpClearLogs();
      setSnap(updated);
      setExpandedId(null);
    } catch {
      // ignore
    }
  };

  const matchesActiveHost = useCallback(
    (target: string) => {
      if (!activeHostName && !activeHostIp) return true;
      return (
        target === activeHostName ||
        target === activeHostIp ||
        target === "active" ||
        target === "all"
      );
    },
    [activeHostName, activeHostIp]
  );

  const visibleLogs = useMemo(() => {
    const logs = snap?.audit_logs ?? [];
    if (filterMode === "current" && (activeHostName || activeHostIp)) {
      return logs.filter((l) => matchesActiveHost(l.target));
    }
    return logs;
  }, [snap, filterMode, activeHostName, activeHostIp, matchesActiveHost]);

  const stats = useMemo(() => {
    const logs = visibleLogs;
    let totalTok = 0;
    let errors = 0;
    for (const l of logs) {
      totalTok += l.est_tokens || 0;
      if (l.status !== "ok") errors += 1;
    }
    return { count: logs.length, totalTok, errors };
  }, [visibleLogs]);

  const activeCalls = snap?.active_calls ?? [];

  return (
    <div className="flex h-full w-full flex-col bg-zinc-900/50 text-[11px] text-zinc-200">
      {/* 顶栏 */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800 px-2.5">
        <div className="flex items-center gap-1.5">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              activeCalls.length > 0
                ? "animate-pulse bg-sky-400"
                : snap?.running
                ? "bg-emerald-400"
                : "bg-zinc-600"
            }`}
          />
          <Sparkles className="h-3.5 w-3.5 text-sky-400" />
          <span className="text-xs font-medium text-zinc-100">AI 动态</span>
        </div>

        <div className="flex items-center gap-1">
          <div className="flex rounded bg-zinc-950/80 p-0.5 text-[10px]">
            <button
              onClick={() => setFilterMode("all")}
              className={`rounded px-1.5 py-0.5 ${
                filterMode === "all"
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              全部
            </button>
            <button
              disabled={!activeHostName}
              onClick={() => setFilterMode("current")}
              title={activeHostName ? `仅看 ${activeHostName}` : "未打开主机标签"}
              className={`rounded px-1.5 py-0.5 disabled:opacity-40 ${
                filterMode === "current"
                  ? "bg-zinc-800 text-sky-300"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              当前
            </button>
          </div>
          <button
            onClick={handleClear}
            title="清空动态流"
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Trash2 className="h-3 w-3" />
          </button>
          <button
            onClick={onOpenSettings}
            title="MCP 权限与接入配置"
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Settings2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* 统计摘要条 */}
      <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-950/40 px-2.5 py-1 font-mono text-[10px] text-zinc-400">
        <div className="flex items-center gap-2">
          <span>调用 {stats.count}</span>
          <span className="text-sky-400/90">~{formatTokens(stats.totalTok)} tok</span>
          {stats.errors > 0 && (
            <span className="text-amber-400">异常 {stats.errors}</span>
          )}
        </div>
        <span className="text-[9px] text-zinc-500">
          {snap?.running ? `:${snap.bound_port ?? snap.config.port}` : "未启动"}
        </span>
      </div>

      {/* 实时动态列表 */}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
        {/* 执行中脉冲卡片 */}
        {activeCalls.map((call) => (
          <div
            key={call.id}
            className="rounded-md border border-sky-500/40 bg-sky-500/10 p-2 shadow-xs"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="flex items-center gap-1.5 font-mono text-[10px] font-medium text-sky-300">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>{call.tool}</span>
              </span>
              <span className="truncate rounded bg-sky-500/20 px-1.5 py-0.2 font-mono text-[9px] text-sky-200">
                {call.target}
              </span>
            </div>
            {call.args_summary && (
              <div className="mt-1 truncate font-mono text-[10px] text-zinc-200">
                {call.args_summary}
              </div>
            )}
          </div>
        ))}

        {/* 空状态 */}
        {activeCalls.length === 0 && visibleLogs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 px-3 py-10 text-center text-zinc-500">
            <Sparkles className="h-7 w-7 text-zinc-700" />
            {snap && !snap.running ? (
              <>
                <div className="space-y-1">
                  <p className="text-xs text-zinc-300">MCP 服务尚未启动</p>
                  <p className="text-[10px] leading-relaxed text-zinc-500">
                    启动后 AI 客户端即可安全接管运维，所有操作将实时显示在此
                  </p>
                </div>
                {startError && (
                  <p className="text-[10px] text-red-400">{startError}</p>
                )}
                <button
                  disabled={starting}
                  onClick={handleStartMcp}
                  className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Power className="h-3.5 w-3.5" />
                  <span>{starting ? "启动中..." : "启动 MCP 服务"}</span>
                </button>
              </>
            ) : (
              <div className="space-y-1">
                <p className="text-xs text-zinc-300">等待 AI 运维操作</p>
                <p className="text-[10px] leading-relaxed text-zinc-500">
                  {filterMode === "current" && activeHostName
                    ? `暂无针对 ${activeHostName} 的 AI 调用记录`
                    : "AI 调用 server / exec / file / service 时会在此实时展示"}
                </p>
                <button
                  onClick={onOpenSettings}
                  className="mt-1 rounded border border-zinc-700 bg-zinc-800/70 px-2.5 py-1 text-[10px] text-zinc-300 hover:bg-zinc-800"
                >
                  查看接入配置与权限
                </button>
              </div>
            )}
          </div>
        ) : (
          visibleLogs.map((log) => {
            const expanded = expandedId === log.id;
            return (
              <div
                key={log.id}
                onClick={() => setExpandedId(expanded ? null : log.id)}
                className={`cursor-pointer rounded-md border p-2 transition-colors ${
                  log.status === "error"
                    ? "border-red-500/30 bg-red-500/5 hover:border-red-500/50"
                    : log.status === "denied"
                    ? "border-amber-500/30 bg-amber-500/5 hover:border-amber-500/50"
                    : "border-zinc-800/90 bg-zinc-950/60 hover:border-zinc-700"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex min-w-0 items-center gap-1">
                    {expanded ? (
                      <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
                    ) : (
                      <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                    )}
                    <span
                      className={`shrink-0 rounded px-1 py-0.2 font-mono text-[9px] uppercase ${
                        log.status === "ok"
                          ? "bg-emerald-500/15 text-emerald-400"
                          : log.status === "denied"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-red-500/20 text-red-400"
                      }`}
                    >
                      {log.status === "ok"
                        ? "OK"
                        : log.status === "denied"
                        ? "拒绝"
                        : "ERR"}
                    </span>
                    <span className="truncate font-mono text-[10px] font-medium text-sky-300">
                      {log.tool}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[9px] text-zinc-500">
                    {log.elapsed_ms}ms
                  </span>
                </div>

                <div className="mt-1 flex items-center justify-between gap-1 pl-4 text-[10px]">
                  <span className="truncate text-zinc-400">{log.target}</span>
                  <span className="shrink-0 font-mono text-[9px] text-zinc-500">
                    {log.est_tokens > 0 ? `~${log.est_tokens}t · ` : ""}
                    {formatTime(log.timestamp_ms)}
                  </span>
                </div>

                {log.args_summary && (
                  <div
                    title={log.args_summary}
                    className="mt-1 truncate rounded bg-zinc-900/90 px-1.5 py-0.5 pl-2 font-mono text-[10px] text-zinc-300"
                  >
                    {log.args_summary}
                  </div>
                )}

                {expanded && log.output_preview && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="mt-1.5 rounded border border-zinc-800 bg-zinc-950 p-1.5"
                  >
                    <div className="mb-1 flex items-center justify-between text-[9px] text-zinc-500">
                      <span>返回摘要</span>
                      <button
                        onClick={async () => {
                          await navigator.clipboard.writeText(log.output_preview);
                          setCopiedId(log.id);
                          setTimeout(() => setCopiedId(null), 1500);
                        }}
                        className="flex items-center gap-0.5 text-zinc-400 hover:text-zinc-200"
                      >
                        {copiedId === log.id ? (
                          <>
                            <Check className="h-2.5 w-2.5 text-emerald-400" />
                            <span className="text-emerald-400">已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-2.5 w-2.5" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] leading-relaxed text-zinc-300 select-text">
                      {log.output_preview}
                    </pre>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
