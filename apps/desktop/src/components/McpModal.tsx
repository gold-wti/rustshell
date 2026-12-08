import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  Power,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  mcpClearLogs,
  McpConfig,
  mcpGetState,
  McpPermissions,
  mcpStart,
  McpStateSnapshot,
  mcpStop,
  mcpUpdateConfig,
} from "../api/tauri";

interface Props {
  onClose: () => void;
  onRunningChange?: (running: boolean) => void;
}

const READONLY_PRESET: McpPermissions = {
  read_hosts_monitor: true,
  ssh_exec: false,
  sftp_read: true,
  sftp_write: false,
  ops_read: true,
  ops_write: false,
  db_read: true,
  db_write: false,
};

const FULL_PRESET: McpPermissions = {
  read_hosts_monitor: true,
  ssh_exec: true,
  sftp_read: true,
  sftp_write: true,
  ops_read: true,
  ops_write: true,
  db_read: true,
  db_write: true,
};

const PERMISSION_ITEMS: {
  key: keyof McpPermissions;
  label: string;
  desc: string;
  write: boolean;
}[] = [
  {
    key: "read_hosts_monitor",
    label: "主机列表与实时监控",
    desc: "查看主机、CPU/内存/网卡监控与系统详情",
    write: false,
  },
  {
    key: "ssh_exec",
    label: "执行远程 Shell 命令",
    desc: "调用 ssh_exec（带 30s 超时与高危命令拦截）",
    write: true,
  },
  {
    key: "sftp_read",
    label: "SFTP 读取文件",
    desc: "浏览远程目录与读取文本文件内容",
    write: false,
  },
  {
    key: "sftp_write",
    label: "SFTP 写入文件",
    desc: "修改或创建远程文本文件",
    write: true,
  },
  {
    key: "ops_read",
    label: "Docker / Systemd / 定时任务查看",
    desc: "查看容器、服务、Crontab 列表与最近日志",
    write: false,
  },
  {
    key: "ops_write",
    label: "Docker / Systemd 服务控制",
    desc: "启停、重启或重载容器与系统服务",
    write: true,
  },
  {
    key: "db_read",
    label: "数据库只读查询",
    desc: "查看库/表结构与 SELECT / SHOW / EXPLAIN",
    write: false,
  },
  {
    key: "db_write",
    label: "数据库写入操作",
    desc: "执行 INSERT / UPDATE / DELETE / DDL",
    write: true,
  },
];

function permsEqual(a: McpPermissions, b: McpPermissions): boolean {
  return (Object.keys(a) as (keyof McpPermissions)[]).every((k) => a[k] === b[k]);
}

export function McpModal({ onClose, onRunningChange }: Props) {
  const [snap, setSnap] = useState<McpStateSnapshot | null>(null);
  const [portInput, setPortInput] = useState("17920");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);

  const loadState = useCallback(async () => {
    try {
      const s = await mcpGetState();
      setSnap(s);
      setPortInput(String(s.config.port));
      onRunningChange?.(s.running);
    } catch (err) {
      setError(String(err));
    }
  }, [onRunningChange]);

  useEffect(() => {
    loadState();
    const timer = window.setInterval(async () => {
      try {
        const s = await mcpGetState();
        setSnap(s);
        onRunningChange?.(s.running);
      } catch {
        // ignore
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [loadState, onRunningChange]);

  const applyConfig = async (next: McpConfig) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await mcpUpdateConfig(next);
      setSnap(updated);
      setPortInput(String(updated.config.port));
      onRunningChange?.(updated.running);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleServer = async () => {
    if (!snap) return;
    setBusy(true);
    setError(null);
    try {
      const updated = snap.running ? await mcpStop() : await mcpStart();
      setSnap(updated);
      onRunningChange?.(updated.running);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePreset = (perms: McpPermissions) => {
    if (!snap) return;
    applyConfig({ ...snap.config, permissions: perms });
  };

  const handleTogglePerm = (key: keyof McpPermissions) => {
    if (!snap) return;
    applyConfig({
      ...snap.config,
      permissions: {
        ...snap.config.permissions,
        [key]: !snap.config.permissions[key],
      },
    });
  };

  const handleApplyPort = () => {
    if (!snap) return;
    const p = Number(portInput);
    if (!Number.isInteger(p) || p < 1024 || p > 65535) {
      setError("端口需为 1024 ~ 65535 之间的整数");
      return;
    }
    applyConfig({ ...snap.config, port: p });
  };

  const handleRegenerateToken = () => {
    if (!snap) return;
    const random = crypto.randomUUID().replace(/-/g, "");
    applyConfig({ ...snap.config, token: `rs_${random}` });
  };

  const mcpClientJson = useMemo(() => {
    if (!snap) return "";
    return JSON.stringify(
      {
        mcpServers: {
          rustshell: {
            url: snap.endpoint,
            headers: {
              Authorization: `Bearer ${snap.config.token}`,
            },
          },
        },
      },
      null,
      2
    );
  }, [snap]);

  const activeTier = useMemo(() => {
    if (!snap) return "custom";
    if (permsEqual(snap.config.permissions, READONLY_PRESET)) return "readonly";
    if (permsEqual(snap.config.permissions, FULL_PRESET)) return "full";
    return "custom";
  }, [snap]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 text-xs shadow-2xl">
        {/* 顶栏 */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 px-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              MCP Server（供 AI 客户端调用）
            </h2>
            {snap && (
              <span
                className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                  snap.running
                    ? "bg-emerald-500/15 text-emerald-400"
                    : "bg-zinc-800 text-zinc-400"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    snap.running ? "bg-emerald-400" : "bg-zinc-500"
                  }`}
                />
                {snap.running ? `运行中 · ${snap.endpoint}` : "已停止"}
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center justify-between bg-red-500/15 px-4 py-1.5 text-red-400">
            <span>{error}</span>
            <button onClick={() => setError(null)} className="text-zinc-400">
              关闭
            </button>
          </div>
        )}

        {!snap ? (
          <div className="py-16 text-center text-zinc-400">加载 MCP 状态中...</div>
        ) : (
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {/* 1. 服务开关、端口与 Token */}
            <div className="grid grid-cols-1 gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 md:grid-cols-3">
              <div className="flex items-center justify-between md:flex-col md:items-start md:justify-center md:gap-1.5">
                <span className="text-zinc-400">服务状态</span>
                <button
                  disabled={busy}
                  onClick={handleToggleServer}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium text-white disabled:opacity-50 ${
                    snap.running
                      ? "bg-red-600 hover:bg-red-500"
                      : "bg-emerald-600 hover:bg-emerald-500"
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  <span>{snap.running ? "停止 MCP 服务" : "启动 MCP 服务"}</span>
                </button>
              </div>

              <div>
                <span className="mb-1 block text-zinc-400">监听端口（仅本机 127.0.0.1）</span>
                <div className="flex gap-1.5">
                  <input
                    value={portInput}
                    onChange={(e) => setPortInput(e.target.value)}
                    className="w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-zinc-100 outline-none focus:border-sky-500"
                  />
                  <button
                    disabled={busy || Number(portInput) === snap.config.port}
                    onClick={handleApplyPort}
                    className="rounded bg-zinc-800 px-2.5 py-1 text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
                  >
                    应用
                  </button>
                </div>
              </div>

              <div>
                <span className="mb-1 block text-zinc-400">Bearer Token</span>
                <div className="flex items-center gap-1">
                  <input
                    readOnly
                    value={snap.config.token}
                    className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-300 outline-none"
                  />
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(snap.config.token);
                      setCopiedToken(true);
                      setTimeout(() => setCopiedToken(false), 1500);
                    }}
                    title="复制 Token"
                    className="rounded bg-zinc-800 p-1.5 text-zinc-300 hover:bg-zinc-700"
                  >
                    {copiedToken ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    disabled={busy}
                    onClick={handleRegenerateToken}
                    title="重新生成 Token"
                    className="rounded bg-zinc-800 p-1.5 text-zinc-300 hover:bg-zinc-700"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* 2. 权限档位预设 + 细粒度勾选 */}
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
                  <Shield className="h-4 w-4 text-sky-400" />
                  <span>AI 权限控制（实时生效）</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    disabled={busy}
                    onClick={() => handlePreset(READONLY_PRESET)}
                    className={`rounded-md border px-2.5 py-1 ${
                      activeTier === "readonly"
                        ? "border-emerald-500 bg-emerald-500/20 text-emerald-300"
                        : "border-zinc-700 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    }`}
                  >
                    只读模式
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => handlePreset(FULL_PRESET)}
                    className={`rounded-md border px-2.5 py-1 ${
                      activeTier === "full"
                        ? "border-amber-500 bg-amber-500/20 text-amber-300"
                        : "border-zinc-700 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    }`}
                  >
                    所有权限
                  </button>
                  {activeTier === "custom" && (
                    <span className="rounded-md border border-sky-500/50 bg-sky-500/15 px-2 py-1 text-sky-300">
                      自定义
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {PERMISSION_ITEMS.map((item) => {
                  const checked = snap.config.permissions[item.key];
                  return (
                    <label
                      key={item.key}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition-colors ${
                        checked
                          ? item.write
                            ? "border-amber-500/40 bg-amber-500/5"
                            : "border-emerald-500/40 bg-emerald-500/5"
                          : "border-zinc-800 bg-zinc-900/40 opacity-70 hover:opacity-100"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={() => handleTogglePerm(item.key)}
                        className="mt-0.5 accent-sky-500"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-zinc-100">
                            {item.label}
                          </span>
                          <span
                            className={`rounded px-1 py-0.2 text-[9px] ${
                              item.write
                                ? "bg-amber-500/20 text-amber-300"
                                : "bg-emerald-500/20 text-emerald-300"
                            }`}
                          >
                            {item.write ? "写/执行" : "只读"}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-400">
                          {item.desc}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* 3. AI 客户端接入配置 JSON */}
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold text-zinc-200">
                  AI 客户端接入配置（Streamable HTTP）
                </span>
                <button
                  onClick={async () => {
                    await navigator.clipboard.writeText(mcpClientJson);
                    setCopiedJson(true);
                    setTimeout(() => setCopiedJson(false), 1500);
                  }}
                  className="flex items-center gap-1 rounded bg-sky-600/20 px-2.5 py-1 text-sky-400 hover:bg-sky-600/30"
                >
                  {copiedJson ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span className="text-emerald-400">已复制 JSON</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>一键复制配置</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto rounded border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-300 select-text">
                {mcpClientJson}
              </pre>
            </div>

            {/* 4. 实时 AI 调用审计日志 */}
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold text-zinc-200">
                  AI 调用审计日志（最近 {snap.audit_logs.length} 条）
                </span>
                <button
                  onClick={async () => {
                    const updated = await mcpClearLogs();
                    setSnap(updated);
                  }}
                  className="flex items-center gap-1 rounded px-2 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>清空</span>
                </button>
              </div>
              <div className="max-h-40 overflow-y-auto divide-y divide-zinc-800/60 rounded border border-zinc-800 bg-zinc-950">
                {snap.audit_logs.length === 0 ? (
                  <div className="py-5 text-center text-[11px] text-zinc-500">
                    暂无 AI 调用记录
                  </div>
                ) : (
                  snap.audit_logs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 font-mono text-[11px]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`rounded px-1 py-0.2 text-[9px] uppercase ${
                            log.status === "ok"
                              ? "bg-emerald-500/20 text-emerald-400"
                              : log.status === "denied"
                              ? "bg-amber-500/20 text-amber-300"
                              : "bg-red-500/20 text-red-400"
                          }`}
                        >
                          {log.status}
                        </span>
                        <span className="text-sky-300">{log.tool}</span>
                        <span className="text-zinc-500">({log.target})</span>
                        <span className="truncate font-sans text-zinc-400">
                          {log.detail}
                        </span>
                      </div>
                      <span className="shrink-0 text-[10px] text-zinc-500">
                        {log.elapsed_ms}ms
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
