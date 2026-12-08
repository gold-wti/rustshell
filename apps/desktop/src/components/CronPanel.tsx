import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Clock,
  Code2,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { CronJob, opsCronList, opsCronSave } from "../api/tauri";

interface Props {
  sessionId?: string;
}

const PRESETS: { label: string; expr: string }[] = [
  { label: "每分钟", expr: "* * * * *" },
  { label: "每 5 分钟", expr: "*/5 * * * *" },
  { label: "每 30 分钟", expr: "*/30 * * * *" },
  { label: "每小时整点", expr: "0 * * * *" },
  { label: "每天 03:00", expr: "0 3 * * *" },
  { label: "每周一 02:00", expr: "0 2 * * 1" },
  { label: "每月 1 日", expr: "0 0 1 * *" },
  { label: "开机自启", expr: "@reboot" },
];

const WEEKDAYS: Record<string, string> = {
  "0": "日",
  "1": "一",
  "2": "二",
  "3": "三",
  "4": "四",
  "5": "五",
  "6": "六",
  "7": "日",
};

function describeCron(expr: string): string {
  const s = expr.trim();
  if (s === "@reboot") return "系统重启时自动执行";
  if (s === "@hourly") return "每小时执行一次";
  if (s === "@daily" || s === "@midnight") return "每天 00:00 执行";
  if (s === "@weekly") return "每周日 00:00 执行";
  if (s === "@monthly") return "每月 1 日 00:00 执行";
  if (s === "@yearly" || s === "@annually") return "每年 1 月 1 日执行";

  const parts = s.split(/\s+/);
  if (parts.length !== 5) return "自定义表达式";
  const [min, hour, dom, mon, dow] = parts;

  if (min === "*" && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return "每分钟执行";
  }
  if (
    min.startsWith("*/") &&
    hour === "*" &&
    dom === "*" &&
    mon === "*" &&
    dow === "*"
  ) {
    return `每 ${min.slice(2)} 分钟执行`;
  }
  if (
    /^\d+$/.test(min) &&
    hour === "*" &&
    dom === "*" &&
    mon === "*" &&
    dow === "*"
  ) {
    return `每小时第 ${min.padStart(2, "0")} 分执行`;
  }
  if (
    /^\d+$/.test(min) &&
    hour.startsWith("*/") &&
    dom === "*" &&
    mon === "*" &&
    dow === "*"
  ) {
    return `每 ${hour.slice(2)} 小时的第 ${min.padStart(2, "0")} 分执行`;
  }
  const timeStr =
    /^\d+$/.test(hour) && /^\d+$/.test(min)
      ? `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`
      : `${hour}时${min}分`;

  if (dom === "*" && mon === "*" && dow === "*") {
    return `每天 ${timeStr} 执行`;
  }
  if (dom === "*" && mon === "*" && dow in WEEKDAYS) {
    return `每周${WEEKDAYS[dow]} ${timeStr} 执行`;
  }
  if (/^\d+$/.test(dom) && mon === "*" && dow === "*") {
    return `每月 ${dom} 日 ${timeStr} 执行`;
  }
  return `分:${min} 时:${hour} 日:${dom} 月:${mon} 周:${dow}`;
}

function buildLine(schedule: string, command: string, enabled: boolean): string {
  const body = `${schedule.trim()} ${command.trim()}`;
  return enabled ? body : `# ${body}`;
}

export function CronPanel({ sessionId }: Props) {
  const [available, setAvailable] = useState(true);
  const [unavailMsg, setUnavailMsg] = useState<string | null>(null);
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [raw, setRaw] = useState("");
  const [rawDraft, setRawDraft] = useState("");
  const [rawMode, setRawMode] = useState(false);

  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // 新建/编辑弹窗
  const [editor, setEditor] = useState<{
    mode: "create" | "edit";
    lineIndex?: number;
    schedule: string;
    command: string;
    enabled: boolean;
  } | null>(null);

  // 删除确认弹窗
  const [deleteTarget, setDeleteTarget] = useState<CronJob | null>(null);

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await opsCronList(sessionId);
      setAvailable(res.available);
      setUnavailMsg(res.message ?? null);
      setJobs(res.jobs);
      setRaw(res.raw);
      setRawDraft(res.raw);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (sessionId) {
      refresh();
    } else {
      setJobs([]);
      setRaw("");
      setRawDraft("");
      setError(null);
      setStatusMsg(null);
    }
  }, [sessionId, refresh]);

  const persistRaw = async (nextRaw: string, successText: string) => {
    if (!sessionId) return;
    setSaving(true);
    setError(null);
    try {
      await opsCronSave(sessionId, nextRaw);
      setStatusMsg(successText);
      await refresh();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleJob = async (job: CronJob) => {
    const lines = raw.split("\n");
    if (job.line_index < lines.length) {
      lines[job.line_index] = buildLine(job.schedule, job.command, !job.enabled);
      await persistRaw(
        lines.join("\n"),
        !job.enabled ? "已启用定时任务" : "已禁用定时任务"
      );
    }
  };

  const handleDeleteJob = async () => {
    if (!deleteTarget) return;
    const lines = raw.split("\n");
    if (deleteTarget.line_index < lines.length) {
      lines.splice(deleteTarget.line_index, 1);
      setDeleteTarget(null);
      await persistRaw(lines.join("\n"), "已删除定时任务");
    }
  };

  const handleEditorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor) return;
    const sched = editor.schedule.trim();
    const cmd = editor.command.trim();
    if (!sched || !cmd) return;

    const newLine = buildLine(sched, cmd, editor.enabled);
    const lines = raw ? raw.split("\n") : [];

    if (editor.mode === "edit" && editor.lineIndex != null && editor.lineIndex < lines.length) {
      lines[editor.lineIndex] = newLine;
    } else {
      // 去掉末尾空行再追加，避免堆积空白行
      while (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
      }
      lines.push(newLine);
    }

    setEditor(null);
    await persistRaw(
      lines.join("\n"),
      editor.mode === "edit" ? "已更新定时任务" : "已添加定时任务"
    );
  };

  const updateCronField = (idx: number, val: string) => {
    if (!editor) return;
    const parts = editor.schedule.trim().startsWith("@")
      ? ["*", "*", "*", "*", "*"]
      : editor.schedule.trim().split(/\s+/);
    while (parts.length < 5) parts.push("*");
    parts[idx] = val.trim() || "*";
    setEditor({ ...editor, schedule: parts.slice(0, 5).join(" ") });
  };

  const filteredJobs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return jobs;
    return jobs.filter(
      (j) =>
        j.command.toLowerCase().includes(q) ||
        j.schedule.toLowerCase().includes(q) ||
        describeCron(j.schedule).toLowerCase().includes(q)
    );
  }, [jobs, query]);

  if (!sessionId) {
    return (
      <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
        连接 SSH 主机后即可可视化管理远程 Crontab 定时任务
      </div>
    );
  }

  const editorFields =
    editor && !editor.schedule.trim().startsWith("@")
      ? (() => {
          const p = editor.schedule.trim().split(/\s+/);
          return [p[0] ?? "*", p[1] ?? "*", p[2] ?? "*", p[3] ?? "*", p[4] ?? "*"];
        })()
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶部工具栏 */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-zinc-800 px-2.5 text-xs">
        <div className="flex items-center gap-2">
          {!rawMode && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索命令或周期..."
                className="w-52 rounded border border-zinc-800 bg-zinc-950 py-1 pl-7 pr-2 text-xs text-zinc-200 outline-none focus:border-sky-500"
              />
            </div>
          )}

          <button
            onClick={() =>
              setEditor({
                mode: "create",
                schedule: "0 3 * * *",
                command: "",
                enabled: true,
              })
            }
            className="flex items-center gap-1 rounded bg-sky-600/20 px-2 py-1 text-sky-400 hover:bg-sky-600/30"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建任务</span>
          </button>

          <button
            onClick={() => setRawMode((v) => !v)}
            className={`flex items-center gap-1 rounded px-2 py-1 ${
              rawMode
                ? "bg-amber-500/20 text-amber-300"
                : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>{rawMode ? "返回卡片视图" : "源码模式"}</span>
          </button>

          {rawMode && (
            <button
              disabled={saving}
              onClick={() => persistRaw(rawDraft, "Crontab 源码已保存")}
              className="flex items-center gap-1 rounded bg-emerald-600/20 px-2.5 py-1 text-emerald-400 hover:bg-emerald-600/30 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? "保存中..." : "保存源码 (⌘S)"}</span>
            </button>
          )}
        </div>

        <button
          onClick={refresh}
          className="flex items-center gap-1 rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>刷新</span>
        </button>
      </div>

      {/* 状态 / 错误条 */}
      {(error || statusMsg) && (
        <div
          className={`flex items-center justify-between px-3 py-1 text-xs ${
            error
              ? "bg-red-500/10 text-red-400"
              : "bg-sky-500/10 text-sky-300"
          }`}
        >
          <span className="truncate">{error || statusMsg}</span>
          <button
            onClick={() => {
              setError(null);
              setStatusMsg(null);
            }}
            className="ml-2 text-zinc-400 hover:text-zinc-200"
          >
            关闭
          </button>
        </div>
      )}

      {/* 主体：卡片视图或源码编辑器 */}
      {!available ? (
        <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
          {unavailMsg || "当前服务器未安装 crontab"}
        </div>
      ) : rawMode ? (
        <textarea
          value={rawDraft}
          onChange={(e) => setRawDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              persistRaw(rawDraft, "Crontab 源码已保存");
            }
          }}
          spellCheck={false}
          placeholder="# 例如：0 3 * * * /usr/local/bin/backup.sh"
          className="flex-1 resize-none bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-200 outline-none select-text"
        />
      ) : (
        <div className="flex-1 overflow-y-auto p-2.5">
          {loading && jobs.length === 0 ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在读取 Crontab...</span>
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-zinc-500">
              当前用户暂无定时任务，点击「新建任务」可视化添加
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {filteredJobs.map((job) => (
                <div
                  key={`${job.line_index}-${job.schedule}`}
                  className={`flex flex-col justify-between rounded-lg border p-2.5 transition-colors ${
                    job.enabled
                      ? "border-zinc-800 bg-zinc-950/70 hover:border-zinc-700"
                      : "border-zinc-800/60 bg-zinc-950/35 opacity-65 hover:opacity-95"
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            job.enabled ? "bg-emerald-400" : "bg-zinc-500"
                          }`}
                        />
                        <Clock className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-sky-300">
                          {job.schedule}
                        </span>
                      </div>
                      <span className="truncate text-[10px] text-zinc-400">
                        {describeCron(job.schedule)}
                      </span>
                    </div>

                    <div
                      title={job.command}
                      className="line-clamp-2 break-all rounded bg-zinc-900/90 px-2 py-1 font-mono text-[11px] text-zinc-200"
                    >
                      {job.command}
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center gap-1 border-t border-zinc-800/80 pt-2 text-[11px]">
                    <button
                      disabled={saving}
                      onClick={() => handleToggleJob(job)}
                      className={`flex items-center gap-1 rounded px-2 py-1 disabled:opacity-40 ${
                        job.enabled
                          ? "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                          : "bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25"
                      }`}
                    >
                      {job.enabled ? (
                        <>
                          <Square className="h-3 w-3" />
                          <span>禁用</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3" />
                          <span>启用</span>
                        </>
                      )}
                    </button>

                    <button
                      onClick={() =>
                        setEditor({
                          mode: "edit",
                          lineIndex: job.line_index,
                          schedule: job.schedule,
                          command: job.command,
                          enabled: job.enabled,
                        })
                      }
                      className="flex items-center gap-1 rounded bg-zinc-800/90 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
                    >
                      <Pencil className="h-3 w-3" />
                      <span>编辑</span>
                    </button>

                    <button
                      disabled={saving}
                      onClick={() => setDeleteTarget(job)}
                      className="ml-auto flex items-center gap-1 rounded bg-red-500/10 px-2 py-1 text-red-400 hover:bg-red-500/20 disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>删除</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 可视化新建 / 编辑弹窗 */}
      {editor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
          <form
            onSubmit={handleEditorSubmit}
            className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-900 p-5 text-xs shadow-2xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">
                {editor.mode === "create" ? "新建定时任务" : "编辑定时任务"}
              </h3>
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              {/* 常用预设 */}
              <div>
                <div className="mb-1.5 text-zinc-400">快捷周期预设</div>
                <div className="flex flex-wrap gap-1.5">
                  {PRESETS.map((p) => (
                    <button
                      key={p.expr}
                      type="button"
                      onClick={() =>
                        setEditor({ ...editor, schedule: p.expr })
                      }
                      className={`rounded border px-2 py-1 text-[11px] ${
                        editor.schedule.trim() === p.expr
                          ? "border-sky-500 bg-sky-500/20 text-sky-300"
                          : "border-zinc-700 bg-zinc-950 text-zinc-300 hover:border-zinc-600"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 5 段可视化输入框 */}
              {editorFields && (
                <div className="grid grid-cols-5 gap-2">
                  {[
                    ["分 (0-59)", 0],
                    ["时 (0-23)", 1],
                    ["日 (1-31)", 2],
                    ["月 (1-12)", 3],
                    ["周 (0-7)", 4],
                  ].map(([label, idx]) => (
                    <label key={String(label)} className="block">
                      <span className="mb-1 block text-[10px] text-zinc-400">
                        {label}
                      </span>
                      <input
                        value={editorFields[idx as number]}
                        onChange={(e) =>
                          updateCronField(idx as number, e.target.value)
                        }
                        className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-center font-mono text-zinc-100 outline-none focus:border-sky-500"
                      />
                    </label>
                  ))}
                </div>
              )}

              {/* 完整表达式 + 中文实时预览 */}
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-zinc-400">Cron 表达式</span>
                  <input
                    required
                    value={editor.schedule}
                    onChange={(e) =>
                      setEditor({ ...editor, schedule: e.target.value })
                    }
                    className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-sky-300 outline-none focus:border-sky-500"
                  />
                </label>
                <div>
                  <span className="mb-1 block text-zinc-400">执行说明预览</span>
                  <div className="flex h-[30px] items-center rounded border border-zinc-800 bg-zinc-950/70 px-2.5 text-emerald-400">
                    {describeCron(editor.schedule)}
                  </div>
                </div>
              </div>

              {/* 执行命令 */}
              <label className="block">
                <span className="mb-1 block text-zinc-400">执行命令 *</span>
                <input
                  required
                  autoFocus
                  value={editor.command}
                  onChange={(e) =>
                    setEditor({ ...editor, command: e.target.value })
                  }
                  placeholder="例如：/usr/bin/bash /root/backup.sh >> /var/log/backup.log 2>&1"
                  className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 outline-none focus:border-sky-500"
                />
              </label>

              <label className="flex items-center gap-2 text-zinc-300">
                <input
                  type="checkbox"
                  checked={editor.enabled}
                  onChange={(e) =>
                    setEditor({ ...editor, enabled: e.target.checked })
                  }
                  className="accent-sky-500"
                />
                <span>保存后立即启用该任务</span>
              </label>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-md bg-sky-600 px-4 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {saving ? "保存中..." : "保存到服务器"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 删除确认弹窗 */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-xs shadow-2xl">
            <div className="mb-2 font-semibold text-zinc-100">确认删除定时任务</div>
            <p className="mb-3 break-all font-mono text-zinc-400">
              {deleteTarget.schedule} {deleteTarget.command}
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="rounded px-3 py-1.5 text-zinc-400 hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                onClick={handleDeleteJob}
                className="rounded bg-red-600 px-3 py-1.5 text-white hover:bg-red-500"
              >
                删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
