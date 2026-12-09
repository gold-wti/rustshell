import { useCallback, useEffect, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  ArrowUp,
  ChevronRight,
  Copy,
  Download,
  File as FileIcon,
  FileEdit,
  FilePlus,
  Folder,
  FolderPlus,
  Loader2,
  Package,
  Pencil,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import {
  sftpChmod,
  sftpCreateFile,
  sftpDelete,
  sftpDownload,
  sftpFastDelete,
  SftpFileEntry,
  sftpListDir,
  sftpMkdir,
  sftpPackDownload,
  sftpPackUpload,
  sftpReadText,
  sftpRename,
  sftpUpload,
  sftpWriteText,
} from "../api/tauri";

interface Props {
  sessionId?: string;
  jumpRequest?: { path: string; nonce: number } | null;
}

type DialogState =
  | { kind: "create"; createType: "dir" | "file"; value: string }
  | { kind: "rename"; entry: SftpFileEntry; value: string }
  | { kind: "delete"; entry: SftpFileEntry; fast: boolean }
  | { kind: "chmod"; entry: SftpFileEntry; mode: string; recursive: boolean }
  | {
      kind: "editor";
      entry: SftpFileEntry;
      content: string;
      original: string;
      saving: boolean;
    };

interface ContextMenuState {
  x: number;
  y: number;
  entry: SftpFileEntry | null;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(1)} ${units[i]}`;
}

function formatTime(epochSec?: number | null): string {
  if (!epochSec) return "-";
  const d = new Date(epochSec * 1000);
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatPerms(mode?: number | null): string {
  if (mode == null) return "-";
  return (mode & 0o777).toString(8).padStart(3, "0");
}

function parentPath(path: string): string {
  if (!path || path === "/") return "/";
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  if (idx <= 0) return "/";
  return trimmed.slice(0, idx);
}

function joinRemote(base: string, name: string): string {
  if (base === "/") return `/${name}`;
  return `${base.replace(/\/+$/, "")}/${name}`;
}

export function SftpPanel({ sessionId, jumpRequest }: Props) {
  const [cwd, setCwd] = useState(".");
  const [pathInput, setPathInput] = useState(".");
  const [entries, setEntries] = useState<SftpFileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<{
    label: string;
    transferred: number;
    total: number;
    speedBps: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [subMenu, setSubMenu] = useState<"create" | "pack" | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDir = useCallback(
    async (targetPath: string) => {
      if (!sessionId) return;
      setLoading(true);
      setError(null);
      try {
        const res = await sftpListDir(sessionId, targetPath);
        setCwd(res.path);
        setPathInput(res.path);
        setEntries(res.entries);
      } catch (err) {
        setError(String(err));
      } finally {
        setLoading(false);
      }
    },
    [sessionId]
  );

  useEffect(() => {
    if (sessionId) {
      loadDir(".");
    } else {
      setEntries([]);
      setCwd(".");
      setPathInput(".");
      setError(null);
      setStatusMsg(null);
      setMenu(null);
      setDialog(null);
    }
  }, [sessionId, loadDir]);

  useEffect(() => {
    if (sessionId && jumpRequest?.path) {
      loadDir(jumpRequest.path);
    }
  }, [sessionId, jumpRequest?.nonce, jumpRequest?.path, loadDir]);

  // 点击页面任意处或按 Esc 关闭右键菜单
  useEffect(() => {
    if (!menu) return;
    const close = () => {
      setMenu(null);
      setSubMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const openContextMenu = (e: React.MouseEvent, entry: SftpFileEntry | null) => {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 196;
    const menuH = 340;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 12);
    setSubMenu(null);
    setMenu({ x: Math.max(8, x), y: Math.max(8, y), entry });
  };

  const handleUpload = async () => {
    if (!sessionId) return;
    const selected = await open({ multiple: false });
    if (!selected || Array.isArray(selected)) return;
    const filename = selected.split(/[/\\]/).pop();
    if (!filename) return;
    const remotePath = joinRemote(cwd, filename);
    const startTs = Date.now();
    setStatusMsg(null);
    setError(null);
    setTransfer({ label: `上传 ${filename}`, transferred: 0, total: 0, speedBps: 0 });
    try {
      const bytes = await sftpUpload(sessionId, selected, remotePath, (p) => {
        const elapsed = Math.max((Date.now() - startTs) / 1000, 0.1);
        setTransfer({
          label: `上传 ${filename}`,
          transferred: p.transferred,
          total: p.total,
          speedBps: p.transferred / elapsed,
        });
      });
      setTransfer(null);
      setStatusMsg(`已上传 ${filename} (${formatSize(bytes)})`);
      await loadDir(cwd);
    } catch (err) {
      setTransfer(null);
      setError(`上传失败: ${String(err)}`);
    }
  };

  const handleDownload = async (entry: SftpFileEntry) => {
    if (!sessionId || entry.is_dir) return;
    const target = await save({ defaultPath: entry.name });
    if (!target) return;
    const startTs = Date.now();
    setStatusMsg(null);
    setError(null);
    setTransfer({
      label: `下载 ${entry.name}`,
      transferred: 0,
      total: entry.size,
      speedBps: 0,
    });
    try {
      const bytes = await sftpDownload(sessionId, entry.path, target, (p) => {
        const elapsed = Math.max((Date.now() - startTs) / 1000, 0.1);
        setTransfer({
          label: `下载 ${entry.name}`,
          transferred: p.transferred,
          total: p.total || entry.size,
          speedBps: p.transferred / elapsed,
        });
      });
      setTransfer(null);
      setStatusMsg(`已下载 ${entry.name} (${formatSize(bytes)})`);
    } catch (err) {
      setTransfer(null);
      setError(`下载失败: ${String(err)}`);
    }
  };

  const handlePackUploadDir = async () => {
    if (!sessionId) return;
    const selected = await open({ directory: true, multiple: false });
    if (!selected || Array.isArray(selected)) return;
    const name = selected.split(/[/\\]/).pop() || selected;
    setStatusMsg(`正在打包压缩并上传 ${name}...`);
    setError(null);
    try {
      const bytes = await sftpPackUpload(sessionId, selected, cwd);
      setStatusMsg(`打包上传完成 ${name}（压缩传输 ${formatSize(bytes)}）`);
      await loadDir(cwd);
    } catch (err) {
      setError(`打包上传失败: ${String(err)}`);
      setStatusMsg(null);
    }
  };

  const handlePackDownload = async (entry: SftpFileEntry) => {
    if (!sessionId) return;
    const targetDir = await open({
      directory: true,
      multiple: false,
      title: `选择 ${entry.name} 解压保存目录`,
    });
    if (!targetDir || Array.isArray(targetDir)) return;
    setStatusMsg(`正在打包下载并解压 ${entry.name}...`);
    setError(null);
    try {
      const bytes = await sftpPackDownload(sessionId, entry.path, targetDir);
      setStatusMsg(`打包下载完成 ${entry.name}（压缩传输 ${formatSize(bytes)}）`);
    } catch (err) {
      setError(`打包下载失败: ${String(err)}`);
      setStatusMsg(null);
    }
  };

  const handleOpenEditor = async (entry: SftpFileEntry) => {
    if (!sessionId || entry.is_dir) return;
    setStatusMsg(`正在读取 ${entry.name}...`);
    setError(null);
    try {
      const content = await sftpReadText(sessionId, entry.path);
      setStatusMsg(null);
      setDialog({
        kind: "editor",
        entry,
        content,
        original: content,
        saving: false,
      });
    } catch (err) {
      setError(`打开失败: ${String(err)}`);
      setStatusMsg(null);
    }
  };

  const handleCopyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      setStatusMsg(`已复制路径: ${path}`);
    } catch {
      // ignore
    }
  };

  const submitDialog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId || !dialog) return;
    setBusy(true);
    setError(null);
    try {
      if (dialog.kind === "create") {
        const name = dialog.value.trim();
        if (!name) return;
        const target = joinRemote(cwd, name);
        if (dialog.createType === "dir") {
          await sftpMkdir(sessionId, target);
          setStatusMsg(`已新建文件夹 ${name}`);
        } else {
          await sftpCreateFile(sessionId, target);
          setStatusMsg(`已新建文件 ${name}`);
        }
        setDialog(null);
        await loadDir(cwd);
      } else if (dialog.kind === "rename") {
        const name = dialog.value.trim();
        if (!name || name === dialog.entry.name) {
          setDialog(null);
          return;
        }
        const nextPath = joinRemote(parentPath(dialog.entry.path), name);
        await sftpRename(sessionId, dialog.entry.path, nextPath);
        setStatusMsg(`已重命名为 ${name}`);
        setDialog(null);
        await loadDir(cwd);
      } else if (dialog.kind === "delete") {
        if (dialog.fast) {
          await sftpFastDelete(sessionId, dialog.entry.path);
        } else {
          await sftpDelete(sessionId, dialog.entry.path, dialog.entry.is_dir);
        }
        setStatusMsg(`已删除 ${dialog.entry.name}`);
        setDialog(null);
        await loadDir(cwd);
      } else if (dialog.kind === "chmod") {
        await sftpChmod(
          sessionId,
          dialog.entry.path,
          dialog.mode.trim(),
          dialog.recursive
        );
        setStatusMsg(`已修改 ${dialog.entry.name} 权限为 ${dialog.mode}`);
        setDialog(null);
        await loadDir(cwd);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEditor = async () => {
    if (!sessionId || dialog?.kind !== "editor") return;
    setDialog({ ...dialog, saving: true });
    setError(null);
    try {
      await sftpWriteText(sessionId, dialog.entry.path, dialog.content);
      setDialog({ ...dialog, original: dialog.content, saving: false });
      setStatusMsg(`已保存 ${dialog.entry.name}`);
      await loadDir(cwd);
    } catch (err) {
      setError(`保存失败: ${String(err)}`);
      setDialog({ ...dialog, saving: false });
    }
  };

  // 可视化 chmod 位切换
  const togglePermBit = (bit: number) => {
    if (dialog?.kind !== "chmod") return;
    const current = parseInt(dialog.mode || "0", 8) || 0;
    const next = (current ^ bit).toString(8).padStart(3, "0");
    setDialog({ ...dialog, mode: next });
  };

  if (!sessionId) {
    return (
      <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
        连接 SSH 主机后自动启用同连接 SFTP 文件管理
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶部工具栏 */}
      <div className="flex h-9 items-center gap-1.5 border-b border-zinc-800 px-2.5 text-xs">
        <button
          onClick={() => loadDir(parentPath(cwd))}
          title="返回上级"
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={() => loadDir(cwd)}
          title="刷新"
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadDir(pathInput);
          }}
          className="flex-1"
        >
          <input
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            className="w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-200 outline-none focus:border-sky-500"
          />
        </form>

        <button
          onClick={() =>
            setDialog({ kind: "create", createType: "dir", value: "" })
          }
          title="新建文件夹或文件"
          className="flex items-center gap-1 rounded px-2 py-1 text-zinc-300 hover:bg-zinc-800"
        >
          <FolderPlus className="h-3.5 w-3.5" />
          <span>新建</span>
        </button>
        <button
          onClick={handlePackUploadDir}
          title="打包压缩并上传整个文件夹"
          className="flex items-center gap-1 rounded px-2 py-1 text-zinc-300 hover:bg-zinc-800"
        >
          <Package className="h-3.5 w-3.5" />
          <span>打包上传</span>
        </button>
        <button
          onClick={handleUpload}
          title="上传文件到当前目录"
          className="flex items-center gap-1 rounded bg-sky-600/20 px-2 py-1 text-sky-400 hover:bg-sky-600/30"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>上传</span>
        </button>
      </div>

      {/* 实时传输进度条 */}
      {transfer && (
        <div className="border-b border-zinc-800 bg-zinc-950/90 px-3 py-1.5 text-[11px]">
          <div className="mb-1 flex items-center justify-between gap-2 text-sky-300">
            <span className="truncate">{transfer.label}</span>
            <span className="shrink-0 font-mono text-zinc-400">
              {transfer.total > 0
                ? `${Math.min(
                    100,
                    Math.round((transfer.transferred / transfer.total) * 100)
                  )}% · ${formatSize(transfer.transferred)} / ${formatSize(
                    transfer.total
                  )}`
                : formatSize(transfer.transferred)}
              {transfer.speedBps > 0
                ? ` · ${formatSize(Math.round(transfer.speedBps))}/s`
                : ""}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className="h-full bg-sky-500 transition-all duration-150"
              style={{
                width: `${
                  transfer.total > 0
                    ? Math.min(100, (transfer.transferred / transfer.total) * 100)
                    : 15
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* 状态提示 / 错误条 */}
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

      {/* 文件列表（空白处也可右键） */}
      <div
        className="flex-1 overflow-y-auto"
        onContextMenu={(e) => openContextMenu(e, null)}
      >
        {loading && entries.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>正在加载目录...</span>
          </div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-zinc-900 text-zinc-500">
              <tr className="border-b border-zinc-800">
                <th className="px-3 py-1.5 font-medium">名称</th>
                <th className="w-24 px-2 py-1.5 font-medium">大小</th>
                <th className="w-20 px-2 py-1.5 font-medium">权限</th>
                <th className="w-32 px-2 py-1.5 font-medium">修改时间</th>
                <th className="w-24 px-2 py-1.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/50">
              {entries.map((entry) => (
                <tr
                  key={entry.path}
                  onContextMenu={(e) => openContextMenu(e, entry)}
                  onDoubleClick={() => {
                    if (entry.is_dir) {
                      loadDir(entry.path);
                    } else {
                      handleOpenEditor(entry);
                    }
                  }}
                  className="group cursor-pointer hover:bg-zinc-800/60"
                >
                  <td className="px-3 py-1.5">
                    <div className="flex items-center gap-2">
                      {entry.is_dir ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <FileIcon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      )}
                      <span className="truncate text-zinc-200">{entry.name}</span>
                    </div>
                  </td>
                  <td className="px-2 py-1.5 font-mono text-zinc-400">
                    {entry.is_dir ? "-" : formatSize(entry.size)}
                  </td>
                  <td className="px-2 py-1.5 font-mono text-zinc-500">
                    {formatPerms(entry.permissions)}
                  </td>
                  <td className="px-2 py-1.5 text-zinc-400">
                    {formatTime(entry.modified)}
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    <div className="inline-flex items-center gap-1 opacity-0 group-hover:opacity-100">
                      {!entry.is_dir && (
                        <>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenEditor(entry);
                            }}
                            title="编辑文件"
                            className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-emerald-400"
                          >
                            <FileEdit className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDownload(entry);
                            }}
                            title="下载"
                            className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-sky-400"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDialog({ kind: "delete", entry, fast: false });
                        }}
                        title="删除"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {entries.length === 0 && !loading && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-zinc-500">
                    空目录（右键可新建文件夹/文件或上传）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* FinalShell 风格右键菜单 */}
      {menu && (
        <div
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 rounded-lg border border-zinc-700/90 bg-zinc-900 py-1 text-xs text-zinc-200 shadow-2xl"
        >
          <button
            onClick={() => {
              setMenu(null);
              loadDir(cwd);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>刷新</span>
          </button>

          <div className="my-1 border-t border-zinc-800" />

          <button
            disabled={!menu.entry}
            onClick={() => {
              const target = menu.entry;
              setMenu(null);
              if (!target) return;
              if (target.is_dir) loadDir(target.path);
              else handleOpenEditor(target);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
          >
            <FileEdit className="h-3.5 w-3.5" />
            <span>{menu.entry?.is_dir ? "打开目录" : "打开 / 文本编辑"}</span>
          </button>

          <button
            onClick={() => {
              const path = menu.entry ? menu.entry.path : cwd;
              setMenu(null);
              handleCopyPath(path);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>复制路径</span>
          </button>

          <div className="my-1 border-t border-zinc-800" />

          <button
            disabled={!menu.entry || menu.entry.is_dir}
            onClick={() => {
              const target = menu.entry;
              setMenu(null);
              if (target) handleDownload(target);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
          >
            <Download className="h-3.5 w-3.5" />
            <span>下载</span>
          </button>

          <button
            onClick={() => {
              setMenu(null);
              handleUpload();
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>上传...</span>
          </button>

          {/* 打包传输子菜单 */}
          <div
            className="relative"
            onMouseEnter={() => setSubMenu("pack")}
            onMouseLeave={() => setSubMenu(null)}
          >
            <button className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white">
              <span className="flex items-center gap-2">
                <Archive className="h-3.5 w-3.5" />
                <span>打包传输</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            {subMenu === "pack" && (
              <div className="absolute left-full top-0 w-44 rounded-lg border border-zinc-700/90 bg-zinc-900 py-1 shadow-2xl">
                <button
                  onClick={() => {
                    setMenu(null);
                    handlePackUploadDir();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>打包上传文件夹...</span>
                </button>
                <button
                  disabled={!menu.entry}
                  onClick={() => {
                    const target = menu.entry;
                    setMenu(null);
                    if (target) handlePackDownload(target);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>打包下载到本机...</span>
                </button>
              </div>
            )}
          </div>

          <div className="my-1 border-t border-zinc-800" />

          {/* 新建子菜单 */}
          <div
            className="relative"
            onMouseEnter={() => setSubMenu("create")}
            onMouseLeave={() => setSubMenu(null)}
          >
            <button className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white">
              <span className="flex items-center gap-2">
                <FolderPlus className="h-3.5 w-3.5" />
                <span>新建</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            {subMenu === "create" && (
              <div className="absolute left-full top-0 w-36 rounded-lg border border-zinc-700/90 bg-zinc-900 py-1 shadow-2xl">
                <button
                  onClick={() => {
                    setMenu(null);
                    setDialog({ kind: "create", createType: "dir", value: "" });
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  <span>新建文件夹</span>
                </button>
                <button
                  onClick={() => {
                    setMenu(null);
                    setDialog({ kind: "create", createType: "file", value: "" });
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
                >
                  <FilePlus className="h-3.5 w-3.5" />
                  <span>新建文件</span>
                </button>
              </div>
            )}
          </div>

          <button
            disabled={!menu.entry}
            onClick={() => {
              const target = menu.entry;
              setMenu(null);
              if (target) {
                setDialog({ kind: "rename", entry: target, value: target.name });
              }
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>重命名</span>
          </button>

          <button
            disabled={!menu.entry}
            onClick={() => {
              const target = menu.entry;
              setMenu(null);
              if (target) {
                setDialog({ kind: "delete", entry: target, fast: false });
              }
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-red-600 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除</span>
          </button>

          <button
            disabled={!menu.entry}
            onClick={() => {
              const target = menu.entry;
              setMenu(null);
              if (target) {
                setDialog({ kind: "delete", entry: target, fast: true });
              }
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-amber-400 hover:bg-red-600 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-amber-400"
          >
            <Zap className="h-3.5 w-3.5" />
            <span>快速删除 (rm命令)</span>
          </button>

          <div className="my-1 border-t border-zinc-800" />

          <button
            disabled={!menu.entry}
            onClick={() => {
              const target = menu.entry;
              setMenu(null);
              if (target) {
                setDialog({
                  kind: "chmod",
                  entry: target,
                  mode:
                    target.permissions != null
                      ? formatPerms(target.permissions)
                      : target.is_dir
                      ? "755"
                      : "644",
                  recursive: false,
                });
              }
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
          >
            <Shield className="h-3.5 w-3.5" />
            <span>文件权限...</span>
          </button>
        </div>
      )}

      {/* 自定义弹窗：新建 / 重命名 / 删除 / 文件权限 */}
      {dialog && dialog.kind !== "editor" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
          <form
            onSubmit={submitDialog}
            className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-sm shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-semibold text-zinc-100">
                {dialog.kind === "create"
                  ? "新建"
                  : dialog.kind === "rename"
                  ? "重命名"
                  : dialog.kind === "delete"
                  ? dialog.fast
                    ? "快速删除 (rm -rf)"
                    : "确认删除"
                  : `文件权限 · ${dialog.entry.name}`}
              </h3>
              <button
                type="button"
                onClick={() => setDialog(null)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {dialog.kind === "create" && (
              <div className="space-y-3">
                <div className="flex gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setDialog({ ...dialog, createType: "dir" })}
                    className={`flex-1 rounded-md border py-1.5 ${
                      dialog.createType === "dir"
                        ? "border-sky-500 bg-sky-500/15 text-sky-300"
                        : "border-zinc-700 text-zinc-400 hover:bg-zinc-800"
                    }`}
                  >
                    文件夹
                  </button>
                  <button
                    type="button"
                    onClick={() => setDialog({ ...dialog, createType: "file" })}
                    className={`flex-1 rounded-md border py-1.5 ${
                      dialog.createType === "file"
                        ? "border-sky-500 bg-sky-500/15 text-sky-300"
                        : "border-zinc-700 text-zinc-400 hover:bg-zinc-800"
                    }`}
                  >
                    空白文件
                  </button>
                </div>
                <input
                  autoFocus
                  required
                  value={dialog.value}
                  onChange={(e) =>
                    setDialog({ ...dialog, value: e.target.value })
                  }
                  placeholder={
                    dialog.createType === "dir"
                      ? "输入文件夹名称"
                      : "输入文件名，例如 config.yaml"
                  }
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
            )}

            {dialog.kind === "rename" && (
              <input
                autoFocus
                required
                value={dialog.value}
                onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
            )}

            {dialog.kind === "delete" && (
              <p className="text-xs leading-relaxed text-zinc-300">
                确定要{dialog.fast ? "使用 rm -rf 强制删除" : "删除"}{" "}
                <span className="font-mono text-red-400">
                  {dialog.entry.path}
                </span>{" "}
                吗？此操作不可恢复。
              </p>
            )}

            {dialog.kind === "chmod" && (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-4 gap-2 text-center text-zinc-400">
                  <div className="text-left">角色</div>
                  <div>读 (4)</div>
                  <div>写 (2)</div>
                  <div>执行 (1)</div>
                  {[
                    ["所有者", 0o400, 0o200, 0o100],
                    ["用户组", 0o040, 0o020, 0o010],
                    ["其他", 0o004, 0o002, 0o001],
                  ].map(([label, r, w, x]) => {
                    const num = parseInt(dialog.mode || "0", 8) || 0;
                    return (
                      <div key={String(label)} className="contents">
                        <div className="text-left text-zinc-300">{label}</div>
                        {[r as number, w as number, x as number].map((bit) => (
                          <label
                            key={bit}
                            className="flex items-center justify-center"
                          >
                            <input
                              type="checkbox"
                              checked={(num & bit) !== 0}
                              onChange={() => togglePermBit(bit)}
                              className="accent-sky-500"
                            />
                          </label>
                        ))}
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between gap-3 pt-1">
                  <label className="flex items-center gap-2">
                    <span className="text-zinc-400">权限值</span>
                    <input
                      value={dialog.mode}
                      onChange={(e) =>
                        setDialog({ ...dialog, mode: e.target.value })
                      }
                      className="w-20 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-zinc-100 outline-none focus:border-sky-500"
                    />
                  </label>
                  {dialog.entry.is_dir && (
                    <label className="flex items-center gap-1.5 text-zinc-300">
                      <input
                        type="checkbox"
                        checked={dialog.recursive}
                        onChange={(e) =>
                          setDialog({ ...dialog, recursive: e.target.checked })
                        }
                        className="accent-sky-500"
                      />
                      <span>递归 (-R)</span>
                    </label>
                  )}
                </div>
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDialog(null)}
                className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy}
                className={`rounded-md px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50 ${
                  dialog.kind === "delete"
                    ? "bg-red-600 hover:bg-red-500"
                    : "bg-sky-600 hover:bg-sky-500"
                }`}
              >
                {busy ? "处理中..." : "确定"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 内置远程文本编辑器弹窗 */}
      {dialog?.kind === "editor" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-xs">
          <div className="flex h-[78vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
            <div className="flex h-10 items-center justify-between border-b border-zinc-800 px-4 text-xs">
              <div className="flex items-center gap-2 font-mono text-zinc-200">
                <FileEdit className="h-4 w-4 text-sky-400" />
                <span>{dialog.entry.path}</span>
                {dialog.content !== dialog.original && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                    未保存
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleSaveEditor}
                  disabled={dialog.saving}
                  className="flex items-center gap-1 rounded bg-sky-600 px-3 py-1 text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{dialog.saving ? "保存中..." : "保存 (⌘S)"}</span>
                </button>
                <button
                  onClick={() => setDialog(null)}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <textarea
              value={dialog.content}
              onChange={(e) =>
                setDialog({ ...dialog, content: e.target.value })
              }
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  handleSaveEditor();
                }
              }}
              spellCheck={false}
              className="flex-1 resize-none bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-100 outline-none select-text"
            />
          </div>
        </div>
      )}
    </div>
  );
}
