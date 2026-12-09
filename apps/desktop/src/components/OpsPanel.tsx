import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Box,
  Cpu,
  Loader2,
  Maximize2,
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  Square,
  Terminal as TerminalIcon,
} from "lucide-react";
import {
  DockerContainer,
  opsDockerAction,
  opsDockerList,
  opsSystemdAction,
  opsSystemdList,
  SystemdUnit,
} from "../api/tauri";
import { LogViewerModal } from "./LogViewerModal";

interface Props {
  mode: "docker" | "systemd";
  sessionId?: string;
  onEnterContainer?: (containerId: string, containerName: string) => void;
  onOpenDockerWorkspace?: () => void;
}

type StatusFilter = "all" | "running" | "stopped";

export function OpsPanel({
  mode,
  sessionId,
  onEnterContainer,
  onOpenDockerWorkspace,
}: Props) {
  const [dockerAvailable, setDockerAvailable] = useState(true);
  const [dockerMsg, setDockerMsg] = useState<string | null>(null);
  const [containers, setContainers] = useState<DockerContainer[]>([]);

  const [systemdAvailable, setSystemdAvailable] = useState(true);
  const [systemdMsg, setSystemdMsg] = useState<string | null>(null);
  const [units, setUnits] = useState<SystemdUnit[]>([]);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logTarget, setLogTarget] = useState<{
    kind: "docker" | "systemd";
    target: string;
    title: string;
  } | null>(null);

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      if (mode === "docker") {
        const res = await opsDockerList(sessionId);
        setDockerAvailable(res.available);
        setDockerMsg(res.message ?? null);
        setContainers(res.containers);
      } else {
        const res = await opsSystemdList(sessionId);
        setSystemdAvailable(res.available);
        setSystemdMsg(res.message ?? null);
        setUnits(res.units);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [mode, sessionId]);

  useEffect(() => {
    if (sessionId) {
      refresh();
    } else {
      setContainers([]);
      setUnits([]);
      setError(null);
    }
  }, [sessionId, mode, refresh]);

  const handleDockerAction = async (
    c: DockerContainer,
    action: "start" | "stop" | "restart"
  ) => {
    if (!sessionId) return;
    setBusyKey(`docker:${c.id}:${action}`);
    setError(null);
    try {
      await opsDockerAction(sessionId, c.id, action);
      await refresh();
    } catch (err) {
      setError(`操作 ${c.name} 失败: ${String(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSystemdAction = async (
    u: SystemdUnit,
    action: "start" | "stop" | "restart" | "reload"
  ) => {
    if (!sessionId) return;
    setBusyKey(`systemd:${u.unit}:${action}`);
    setError(null);
    try {
      await opsSystemdAction(sessionId, u.unit, action);
      await refresh();
    } catch (err) {
      setError(`操作 ${u.unit} 失败: ${String(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const filteredContainers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return containers.filter((c) => {
      if (filter === "running" && c.state !== "running") return false;
      if (filter === "stopped" && c.state === "running") return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.image.toLowerCase().includes(q) ||
        c.ports.toLowerCase().includes(q)
      );
    });
  }, [containers, query, filter]);

  const filteredUnits = useMemo(() => {
    const q = query.trim().toLowerCase();
    return units.filter((u) => {
      const isRunning = u.active === "active";
      if (filter === "running" && !isRunning) return false;
      if (filter === "stopped" && isRunning) return false;
      if (!q) return true;
      return (
        u.unit.toLowerCase().includes(q) ||
        u.description.toLowerCase().includes(q)
      );
    });
  }, [units, query, filter]);

  if (!sessionId) {
    return (
      <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
        连接 SSH 主机后即可管理远程 {mode === "docker" ? "Docker 容器" : "Systemd 服务"}
      </div>
    );
  }

  const available = mode === "docker" ? dockerAvailable : systemdAvailable;
  const unavailableMsg = mode === "docker" ? dockerMsg : systemdMsg;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶部搜索与筛选栏 */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-zinc-800 px-2.5 text-xs">
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                mode === "docker" ? "搜索容器名 / 镜像 / 端口..." : "搜索服务名 / 描述..."
              }
              className="w-56 rounded border border-zinc-800 bg-zinc-950 py-1 pl-7 pr-2 text-xs text-zinc-200 outline-none focus:border-sky-500"
            />
          </div>

          <div className="flex items-center rounded bg-zinc-950 p-0.5 text-[11px]">
            {(
              [
                ["all", "全部"],
                ["running", "运行中"],
                ["stopped", mode === "docker" ? "已停止" : "未运行/异常"],
              ] as [StatusFilter, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setFilter(k)}
                className={`rounded px-2 py-0.5 ${
                  filter === k
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {mode === "docker" && onOpenDockerWorkspace && available && (
            <button
              onClick={onOpenDockerWorkspace}
              title="在独立标签页中打开完整 Docker 管理工作台"
              className="flex items-center gap-1 rounded bg-sky-500/15 px-2.5 py-1 text-sky-400 hover:bg-sky-500/25"
            >
              <Maximize2 className="h-3 w-3" />
              <span>打开工作台</span>
            </button>
          )}
          <button
            onClick={refresh}
            className="flex items-center gap-1 rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>刷新</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between bg-red-500/10 px-3 py-1 text-xs text-red-400">
          <span className="truncate">{error}</span>
          <button
            onClick={() => setError(null)}
            className="ml-2 text-zinc-400 hover:text-zinc-200"
          >
            关闭
          </button>
        </div>
      )}

      {/* 卡片列表区 */}
      <div className="flex-1 overflow-y-auto p-2.5">
        {!available ? (
          <div className="flex h-full items-center justify-center text-xs text-zinc-500">
            {unavailableMsg || "当前服务器不支持此功能"}
          </div>
        ) : loading &&
          (mode === "docker" ? containers.length === 0 : units.length === 0) ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>正在加载...</span>
          </div>
        ) : mode === "docker" ? (
          filteredContainers.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-zinc-500">
              暂无匹配的 Docker 容器
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {filteredContainers.map((c) => {
                const running = c.state === "running";
                const isBusy = busyKey?.startsWith(`docker:${c.id}:`) ?? false;
                return (
                  <div
                    key={c.id}
                    className="flex flex-col justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 p-2.5 hover:border-zinc-700"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              running ? "bg-emerald-400" : "bg-red-400"
                            }`}
                          />
                          <Box className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          <span
                            title={c.name}
                            className="truncate text-xs font-semibold text-zinc-100"
                          >
                            {c.name}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                          {c.status}
                        </span>
                      </div>
                      <div
                        title={c.image}
                        className="truncate font-mono text-[11px] text-zinc-400"
                      >
                        {c.image}
                      </div>
                      {c.ports && (
                        <div
                          title={c.ports}
                          className="truncate font-mono text-[10px] text-zinc-500"
                        >
                          {c.ports}
                        </div>
                      )}
                    </div>

                    <div className="mt-2.5 flex items-center gap-1 border-t border-zinc-800/80 pt-2 text-[11px]">
                      <button
                        disabled={!running || !onEnterContainer}
                        onClick={() => onEnterContainer?.(c.id, c.name)}
                        title="一键进入容器终端"
                        className="flex items-center gap-1 rounded bg-sky-500/15 px-2 py-1 text-sky-400 hover:bg-sky-500/25 disabled:opacity-35"
                      >
                        <TerminalIcon className="h-3 w-3" />
                        <span>终端</span>
                      </button>
                      <button
                        onClick={() =>
                          setLogTarget({
                            kind: "docker",
                            target: c.id,
                            title: `Docker 日志 · ${c.name}`,
                          })
                        }
                        title="查看实时日志"
                        className="flex items-center gap-1 rounded bg-zinc-800/90 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
                      >
                        <ScrollText className="h-3 w-3" />
                        <span>日志</span>
                      </button>
                      <button
                        disabled={isBusy}
                        onClick={() => handleDockerAction(c, "restart")}
                        title="重启容器"
                        className="flex items-center gap-1 rounded bg-zinc-800/90 px-2 py-1 text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
                      >
                        <RotateCw
                          className={`h-3 w-3 ${isBusy ? "animate-spin" : ""}`}
                        />
                        <span>重启</span>
                      </button>
                      <button
                        disabled={isBusy}
                        onClick={() =>
                          handleDockerAction(c, running ? "stop" : "start")
                        }
                        title={running ? "停止容器" : "启动容器"}
                        className={`ml-auto flex items-center gap-1 rounded px-2 py-1 disabled:opacity-40 ${
                          running
                            ? "bg-red-500/15 text-red-400 hover:bg-red-500/25"
                            : "bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25"
                        }`}
                      >
                        {running ? (
                          <>
                            <Square className="h-3 w-3" />
                            <span>停止</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-3 w-3" />
                            <span>启动</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : filteredUnits.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-zinc-500">
            暂无匹配的 Systemd 服务
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
            {filteredUnits.map((u) => {
              const running = u.active === "active";
              const failed = u.active === "failed";
              const isBusy = busyKey?.startsWith(`systemd:${u.unit}:`) ?? false;
              return (
                <div
                  key={u.unit}
                  className="flex flex-col justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 p-2.5 hover:border-zinc-700"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            running
                              ? "bg-emerald-400"
                              : failed
                              ? "bg-red-400"
                              : "bg-zinc-500"
                          }`}
                        />
                        <Cpu className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span
                          title={u.unit}
                          className="truncate font-mono text-xs font-semibold text-zinc-100"
                        >
                          {u.unit}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 font-mono text-[10px] ${
                          running
                            ? "text-emerald-400"
                            : failed
                            ? "text-red-400"
                            : "text-zinc-500"
                        }`}
                      >
                        {u.active} ({u.sub})
                      </span>
                    </div>
                    <div
                      title={u.description}
                      className="truncate text-[11px] text-zinc-400"
                    >
                      {u.description || "-"}
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center gap-1 border-t border-zinc-800/80 pt-2 text-[11px]">
                    <button
                      onClick={() =>
                        setLogTarget({
                          kind: "systemd",
                          target: u.unit,
                          title: `Systemd 日志 · ${u.unit}`,
                        })
                      }
                      className="flex items-center gap-1 rounded bg-zinc-800/90 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
                    >
                      <ScrollText className="h-3 w-3" />
                      <span>日志</span>
                    </button>
                    <button
                      disabled={isBusy}
                      onClick={() => handleSystemdAction(u, "restart")}
                      className="flex items-center gap-1 rounded bg-zinc-800/90 px-2 py-1 text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
                    >
                      <RotateCw
                        className={`h-3 w-3 ${isBusy ? "animate-spin" : ""}`}
                      />
                      <span>重启</span>
                    </button>
                    <button
                      disabled={isBusy}
                      onClick={() =>
                        handleSystemdAction(u, running ? "stop" : "start")
                      }
                      className={`ml-auto flex items-center gap-1 rounded px-2 py-1 disabled:opacity-40 ${
                        running
                          ? "bg-red-500/15 text-red-400 hover:bg-red-500/25"
                          : "bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25"
                      }`}
                    >
                      {running ? (
                        <>
                          <Square className="h-3 w-3" />
                          <span>停止</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3" />
                          <span>启动</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {logTarget && (
        <LogViewerModal
          sessionId={sessionId}
          kind={logTarget.kind}
          target={logTarget.target}
          title={logTarget.title}
          onClose={() => setLogTarget(null)}
        />
      )}
    </div>
  );
}
