import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import {
  connectSsh,
  disconnectSsh,
  opsDockerExecTab,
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
  const sessionIdRef = useRef<string | null>(null);
  const updateTab = useAppStore((s) => s.updateTab);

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
    termRef.current = term;
    fitRef.current = fit;
    term.loadAddon(fit);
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

    const dataDisposable = term.onData((data) => {
      const sid = sessionIdRef.current;
      if (sid) {
        writeSsh(sid, encoder.encode(data)).catch(() => {});
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      fit.fit();
      const sid = sessionIdRef.current;
      if (sid) {
        resizeSsh(sid, term.cols, term.rows).catch(() => {});
      }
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
    } else if (tab.kind === "docker") {
      term.writeln(
        `\x1b[36mEntering container ${tab.title} (${tab.containerId})...\x1b[0m`
      );
    } else {
      term.writeln(
        `\x1b[36mConnecting to ${host.username}@${host.host}:${host.port}...\x1b[0m`
      );
    }

    const connectPromise =
      tab.kind === "docker" && tab.parentSessionId && tab.containerId
        ? opsDockerExecTab(
            tab.parentSessionId,
            tab.containerId,
            term.cols,
            term.rows,
            (chunk) => term.write(chunk)
          )
        : connectSsh(host.id, term.cols, term.rows, (chunk) => {
            term.write(chunk);
          });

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
  }, [
    tab.tabId,
    tab.kind,
    tab.title,
    tab.parentSessionId,
    tab.containerId,
    tab.host,
    tab.reconnectNonce,
    updateTab,
  ]);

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
    if (active && fitRef.current) {
      requestAnimationFrame(() => fitRef.current?.fit());
    }
  }, [active]);

  return (
    <div
      ref={containerRef}
      className={`h-full w-full p-2 ${active ? "block" : "hidden"}`}
    />
  );
}
