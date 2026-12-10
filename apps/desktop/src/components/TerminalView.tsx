import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import {
  ChevronDown,
  ChevronUp,
  Clipboard,
  Copy,
  Eraser,
  Search,
  X,
} from "lucide-react";
import {
  connectSsh,
  disconnectSsh,
  resizeSsh,
  writeSsh,
} from "../api/tauri";
import { TerminalTab, useAppStore } from "../stores/appStore";

interface Props {
  tab: TerminalTab;
  active: boolean;
}

export function TerminalView({ tab, active }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const updateTab = useAppStore((s) => s.updateTab);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  // 1. 初始化 xterm 实例（仅挂载一次，断开/重连保留历史滚屏内容）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 14,
      fontFamily: "JetBrains Mono, Menlo, Monaco, Consolas, monospace",
      allowTransparency: true,
      theme: {
        background: "#09090b",
        foreground: "#e4e4e7",
        cursor: "#38bdf8",
      },
    });

    const fit = new FitAddon();
    const search = new SearchAddon();
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;
    term.loadAddon(fit);
    term.loadAddon(search);
    term.open(el);

    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // 自动降级到默认渲染器
    }

    fit.fit();
    const encoder = new TextEncoder();

    // 拦截 Cmd/Ctrl+F 打开搜索、有选区时 Cmd+C 复制
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      const mod = ev.metaKey || ev.ctrlKey;
      if (mod && ev.key.toLowerCase() === "f") {
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
        return false;
      }
      if (ev.metaKey && ev.key.toLowerCase() === "c" && term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()).catch(() => {});
        return false;
      }
      return true;
    });

    const dataDisposable = term.onData((data) => {
      const sid = sessionIdRef.current;
      if (sid) {
        writeSsh(sid, encoder.encode(data)).catch(() => {});
      }
    });

    let lastCols = term.cols;
    let lastRows = term.rows;
    const syncFit = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return;
      fit.fit();
      const sid = sessionIdRef.current;
      if (sid && (term.cols !== lastCols || term.rows !== lastRows)) {
        lastCols = term.cols;
        lastRows = term.rows;
        resizeSsh(sid, term.cols, term.rows).catch(() => {});
      }
    };

    const resizeObserver = new ResizeObserver(() => {
      syncFit();
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      dataDisposable.dispose();
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sid) {
        disconnectSsh(sid).catch(() => {});
      }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
  }, [tab.tabId]);

  // 2. 连接 / 重连生命周期（随 reconnectNonce 触发）
  useEffect(() => {
    const term = termRef.current;
    const host = tab.host;
    if (!term || !host) return;

    let cancelled = false;
    if (tab.reconnectNonce > 0) {
      term.writeln("\r\n\x1b[36m正在重新连接...\x1b[0m");
    } else {
      term.writeln(
        `\x1b[36mConnecting to ${host.username}@${host.host}:${host.port}...\x1b[0m`
      );
    }

    const connectPromise = connectSsh(
      host.id,
      term.cols,
      term.rows,
      (chunk) => {
        term.write(chunk);
      }
    );

    connectPromise
      .then((sid) => {
        if (cancelled) {
          disconnectSsh(sid).catch(() => {});
          return;
        }
        sessionIdRef.current = sid;
        updateTab(tab.tabId, { sessionId: sid, status: "connected" });
      })
      .catch((err) => {
        if (cancelled) return;
        const message = String(err);
        term.writeln(`\r\n\x1b[31mConnection failed: ${message}\x1b[0m`);
        updateTab(tab.tabId, { status: "error", error: message });
      });

    return () => {
      cancelled = true;
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sid) {
        disconnectSsh(sid).catch(() => {});
      }
    };
  }, [tab.tabId, tab.host, tab.reconnectNonce, updateTab]);

  // 3. 手动点击「断开」时关闭底层会话但保留终端显示
  useEffect(() => {
    if (tab.status === "closed" && sessionIdRef.current) {
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      disconnectSsh(sid).catch(() => {});
      termRef.current?.writeln(
        "\r\n\x1b[33m[已断开连接，右键标签可重新连接]\x1b[0m"
      );
    }
  }, [tab.status]);

  useEffect(() => {
    if (active) {
      requestAnimationFrame(() => {
        const el = containerRef.current;
        if (el && el.clientWidth >= 20 && el.clientHeight >= 20) {
          fitRef.current?.fit();
        }
        termRef.current?.focus();
      });
    }
  }, [active]);

  // 全局监听 Cmd/Ctrl+F（焦点不在 xterm 内部时也能呼出）
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [ctxMenu]);

  const handleCopy = async () => {
    const sel = termRef.current?.getSelection();
    if (sel) {
      await navigator.clipboard.writeText(sel).catch(() => {});
    }
  };

  const handlePaste = async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        await writeSsh(sid, new TextEncoder().encode(text));
      }
    } catch {
      // ignore
    }
  };

  return (
    <div
      className={`absolute inset-0 h-full w-full ${
        active
          ? "visible z-10 opacity-100"
          : "invisible pointer-events-none z-0 opacity-0"
      }`}
      onContextMenu={(e) => {
        e.preventDefault();
        setCtxMenu({
          x: Math.min(e.clientX, window.innerWidth - 156),
          y: Math.min(e.clientY, window.innerHeight - 150),
        });
      }}
    >
      <div ref={containerRef} className="h-full w-full p-2" />

      {/* ⌘F 终端搜索浮窗 */}
      {searchOpen && (
        <div className="absolute right-4 top-3 z-30 flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900/95 px-2 py-1 text-xs shadow-xl backdrop-blur-xs">
          <Search className="h-3.5 w-3.5 text-zinc-400" />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => {
              const v = e.target.value;
              setSearchQuery(v);
              if (v) searchRef.current?.findNext(v, { incremental: true });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (!searchQuery) return;
                if (e.shiftKey) searchRef.current?.findPrevious(searchQuery);
                else searchRef.current?.findNext(searchQuery);
              } else if (e.key === "Escape") {
                setSearchOpen(false);
                termRef.current?.focus();
              }
            }}
            placeholder="搜索终端输出..."
            className="w-44 bg-transparent px-1 py-0.5 text-zinc-100 outline-none"
          />
          <button
            onClick={() => searchQuery && searchRef.current?.findPrevious(searchQuery)}
            title="上一个 (Shift+Enter)"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => searchQuery && searchRef.current?.findNext(searchQuery)}
            title="下一个 (Enter)"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => {
              setSearchOpen(false);
              termRef.current?.focus();
            }}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 终端右键菜单 */}
      {ctxMenu && (
        <div
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-36 rounded-lg border border-zinc-700 bg-zinc-900 py-1 text-xs text-zinc-200 shadow-2xl"
        >
          <button
            disabled={!termRef.current?.hasSelection()}
            onClick={() => {
              setCtxMenu(null);
              handleCopy();
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-35"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>复制</span>
          </button>
          <button
            disabled={!sessionIdRef.current}
            onClick={() => {
              setCtxMenu(null);
              handlePaste();
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-35"
          >
            <Clipboard className="h-3.5 w-3.5" />
            <span>粘贴</span>
          </button>
          <div className="my-1 border-t border-zinc-800" />
          <button
            onClick={() => {
              setCtxMenu(null);
              setSearchOpen(true);
              requestAnimationFrame(() => searchInputRef.current?.focus());
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
          >
            <Search className="h-3.5 w-3.5" />
            <span>搜索 (⌘F)</span>
          </button>
          <button
            onClick={() => {
              setCtxMenu(null);
              termRef.current?.clear();
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
          >
            <Eraser className="h-3.5 w-3.5" />
            <span>清屏</span>
          </button>
        </div>
      )}
    </div>
  );
}
