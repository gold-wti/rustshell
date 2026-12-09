import { useEffect, useMemo, useState } from "react";
import { Check, Copy, FolderOpen, Loader2, X } from "lucide-react";
import { dockerInspect } from "../api/tauri";

interface Props {
  sessionId: string;
  containerId: string;
  containerName: string;
  onOpenSftp?: (path: string) => void;
  onClose: () => void;
}

type InspectTab = "summary" | "env" | "mounts" | "networks" | "raw";

export function DockerInspectModal({
  sessionId,
  containerId,
  containerName,
  onOpenSftp,
  onClose,
}: Props) {
  const [raw, setRaw] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<InspectTab>("summary");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    dockerInspect(sessionId, containerId)
      .then((res) => {
        if (active) setRaw(res);
      })
      .catch((err) => {
        if (active) setError(String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sessionId, containerId]);

  const parsed = useMemo(() => {
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr[0] : arr;
    } catch {
      return null;
    }
  }, [raw]);

  const copyRaw = async () => {
    try {
      await navigator.clipboard.writeText(
        parsed ? JSON.stringify(parsed, null, 2) : raw
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const envs: string[] = parsed?.Config?.Env ?? [];
  const mounts: Array<{
    Type?: string;
    Source?: string;
    Destination?: string;
    RW?: boolean;
  }> = parsed?.Mounts ?? [];
  const networks: Record<
    string,
    { IPAddress?: string; Gateway?: string; MacAddress?: string }
  > = parsed?.NetworkSettings?.Networks ?? {};

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-zinc-100">
              容器详情 · {containerName}
            </h3>
            <p className="font-mono text-[11px] text-zinc-500">{containerId}</p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={copyRaw}
              className="flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copied ? "已复制" : "复制 JSON"}</span>
            </button>
            <button
              onClick={onClose}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 border-b border-zinc-800 bg-zinc-950/50 px-4 py-1.5 text-xs">
          {(
            [
              ["summary", "概览"],
              ["env", `环境变量 (${envs.length})`],
              ["mounts", `挂载 (${mounts.length})`],
              ["networks", `网络 (${Object.keys(networks).length})`],
              ["raw", "原始 JSON"],
            ] as [InspectTab, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`rounded px-2.5 py-1 ${
                tab === k
                  ? "bg-zinc-800 text-sky-400"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 text-xs">
          {loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在加载容器配置...</span>
            </div>
          ) : error ? (
            <div className="rounded border border-red-500/30 bg-red-500/10 p-3 text-red-400">
              {error}
            </div>
          ) : tab === "summary" && parsed ? (
            <div className="space-y-2">
              {(
                [
                  ["完整 ID", parsed.Id],
                  ["镜像", parsed.Config?.Image],
                  ["状态", parsed.State?.Status],
                  ["创建时间", parsed.Created],
                  ["启动时间", parsed.State?.StartedAt],
                  ["重启策略", parsed.HostConfig?.RestartPolicy?.Name],
                  ["工作目录", parsed.Config?.WorkingDir || "-"],
                  [
                    "启动命令",
                    [
                      ...(parsed.Config?.Entrypoint ?? []),
                      ...(parsed.Config?.Cmd ?? []),
                    ].join(" ") || "-",
                  ],
                ] as [string, string][]
              ).map(([label, val]) => (
                <div
                  key={label}
                  className="grid grid-cols-[110px_1fr] gap-2 rounded border border-zinc-800/70 bg-zinc-950/60 px-3 py-2"
                >
                  <span className="text-zinc-500">{label}</span>
                  <span className="break-all font-mono text-zinc-200">
                    {val || "-"}
                  </span>
                </div>
              ))}
            </div>
          ) : tab === "env" ? (
            envs.length === 0 ? (
              <div className="text-zinc-500">无环境变量</div>
            ) : (
              <div className="space-y-1">
                {envs.map((line, i) => {
                  const idx = line.indexOf("=");
                  const k = idx >= 0 ? line.slice(0, idx) : line;
                  const v = idx >= 0 ? line.slice(idx + 1) : "";
                  return (
                    <div
                      key={i}
                      className="grid grid-cols-[200px_1fr] gap-2 rounded border border-zinc-800/60 bg-zinc-950/60 px-2.5 py-1.5 font-mono"
                    >
                      <span className="truncate text-sky-400" title={k}>
                        {k}
                      </span>
                      <span className="break-all text-zinc-300">{v}</span>
                    </div>
                  );
                })}
              </div>
            )
          ) : tab === "mounts" ? (
            mounts.length === 0 ? (
              <div className="text-zinc-500">无挂载卷</div>
            ) : (
              <div className="space-y-1.5">
                {mounts.map((m, i) => (
                  <div
                    key={i}
                    className="rounded border border-zinc-800/70 bg-zinc-950/60 p-2.5 font-mono"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">
                          {m.Type || "bind"}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 ${
                            m.RW
                              ? "bg-emerald-500/15 text-emerald-400"
                              : "bg-amber-500/15 text-amber-400"
                          }`}
                        >
                          {m.RW ? "读写 (RW)" : "只读 (RO)"}
                        </span>
                      </div>
                      {onOpenSftp && m.Source && (
                        <button
                          onClick={() => {
                            onOpenSftp(m.Source!);
                            onClose();
                          }}
                          className="flex items-center gap-1 rounded px-2 py-0.5 font-sans text-sky-400 hover:bg-sky-500/15"
                        >
                          <FolderOpen className="h-3 w-3" />
                          <span>SFTP 打开</span>
                        </button>
                      )}
                    </div>
                    <div className="break-all text-zinc-400">
                      宿主机: <span className="text-zinc-200">{m.Source}</span>
                    </div>
                    <div className="break-all text-zinc-400">
                      容器内:{" "}
                      <span className="text-sky-300">{m.Destination}</span>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : tab === "networks" ? (
            Object.keys(networks).length === 0 ? (
              <div className="text-zinc-500">无网络配置</div>
            ) : (
              <div className="space-y-1.5">
                {Object.entries(networks).map(([netName, info]) => (
                  <div
                    key={netName}
                    className="rounded border border-zinc-800/70 bg-zinc-950/60 p-2.5 font-mono"
                  >
                    <div className="mb-1 font-sans text-xs font-semibold text-sky-400">
                      {netName}
                    </div>
                    <div className="text-zinc-400">
                      IP:{" "}
                      <span className="text-zinc-200">
                        {info.IPAddress || "-"}
                      </span>
                    </div>
                    <div className="text-zinc-400">
                      网关:{" "}
                      <span className="text-zinc-200">
                        {info.Gateway || "-"}
                      </span>
                    </div>
                    <div className="text-zinc-400">
                      MAC:{" "}
                      <span className="text-zinc-200">
                        {info.MacAddress || "-"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <pre className="overflow-x-auto rounded border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
              {parsed ? JSON.stringify(parsed, null, 2) : raw}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
