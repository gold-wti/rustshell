import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Pause,
  Play,
  ScrollText,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { opsLogStreamStart, opsLogStreamStop } from "../api/tauri";

interface Props {
  sessionId: string;
  kind: "docker" | "systemd";
  target: string;
  title: string;
  onClose: () => void;
}

const MAX_LOG_CHARS = 300_000;

export function LogViewerModal({
  sessionId,
  kind,
  target,
  title,
  onClose,
}: Props) {
  const [rawLogs, setRawLogs] = useState("");
  const [filter, setFilter] = useState("");
  const [tail, setTail] = useState<number>(200);
  const [timestamps, setTimestamps] = useState<boolean>(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [streaming, setStreaming] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const streamIdRef = useRef<string | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRawLogs("");
    setError(null);
    setStreaming(true);

    opsLogStreamStart(
      sessionId,
      kind,
      target,
      (chunk) => {
        if (cancelled) return;
        // 去除终端回车控制符，保持日志整洁
        const clean = chunk.replace(/\r/g, "");
        setRawLogs((prev) => {
          const next = prev + clean;
          return next.length > MAX_LOG_CHARS
            ? next.slice(next.length - MAX_LOG_CHARS)
            : next;
        });
      },
      { tail, timestamps }
    )
      .then((sid) => {
        if (cancelled) {
          opsLogStreamStop(sid).catch(() => {});
          return;
        }
        streamIdRef.current = sid;
      })
      .catch((err) => {
        if (!cancelled) {
          setError(String(err));
          setStreaming(false);
        }
      });

    return () => {
      cancelled = true;
      const sid = streamIdRef.current;
      streamIdRef.current = null;
      if (sid) {
        opsLogStreamStop(sid).catch(() => {});
      }
    };
  }, [sessionId, kind, target, tail, timestamps]);

  const displayedLogs = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rawLogs;
    return rawLogs
      .split("\n")
      .filter((line) => line.toLowerCase().includes(q))
      .join("\n");
  }, [rawLogs, filter]);

  useEffect(() => {
    if (autoScroll && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [displayedLogs, autoScroll]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displayedLogs);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-xs">
      <div className="flex h-[80vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
        {/* 顶栏 */}
        <div className="flex h-11 items-center justify-between gap-3 border-b border-zinc-800 px-4 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <ScrollText className="h-4 w-4 shrink-0 text-sky-400" />
            <span className="truncate font-mono font-medium text-zinc-100">
              {title}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] ${
                streaming
                  ? "bg-emerald-500/15 text-emerald-400"
                  : "bg-zinc-800 text-zinc-400"
              }`}
            >
              {streaming ? "实时追踪中" : "已停止"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="关键词过滤..."
                className="w-44 rounded border border-zinc-700 bg-zinc-950 py-1 pl-7 pr-2 text-xs text-zinc-200 outline-none focus:border-sky-500"
              />
            </div>

            <select
              value={tail}
              onChange={(e) => setTail(Number(e.target.value))}
              title="历史日志行数"
              className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-200 outline-none focus:border-sky-500"
            >
              <option value={200}>最近 200 行</option>
              <option value={500}>最近 500 行</option>
              <option value={1000}>最近 1000 行</option>
            </select>

            {kind === "docker" && (
              <button
                onClick={() => setTimestamps((v) => !v)}
                className={`rounded px-2 py-1 ${
                  timestamps
                    ? "bg-sky-500/20 text-sky-300"
                    : "bg-zinc-800 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                时间戳
              </button>
            )}

            <button
              onClick={() => setAutoScroll((v) => !v)}
              className={`flex items-center gap-1 rounded px-2 py-1 ${
                autoScroll
                  ? "bg-sky-500/20 text-sky-300"
                  : "bg-zinc-800 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {autoScroll ? (
                <>
                  <Pause className="h-3.5 w-3.5" />
                  <span>暂停滚动</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  <span>自动滚动</span>
                </>
              )}
            </button>

            <button
              onClick={handleCopy}
              className="flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-400">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>复制</span>
                </>
              )}
            </button>

            <button
              onClick={() => setRawLogs("")}
              title="清空显示"
              className="rounded bg-zinc-800 p-1.5 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>

            <button
              onClick={onClose}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="bg-red-500/15 px-4 py-1.5 text-xs text-red-400">
            日志流启动失败: {error}
          </div>
        )}

        {/* 日志主体 */}
        <pre
          ref={preRef}
          className="flex-1 overflow-auto bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed text-zinc-200 whitespace-pre-wrap break-all select-text"
        >
          {displayedLogs || "等待日志输出..."}
        </pre>
      </div>
    </div>
  );
}
