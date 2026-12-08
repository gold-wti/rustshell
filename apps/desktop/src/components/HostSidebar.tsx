import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Pencil,
  Play,
  Plus,
  Server,
  ShieldOff,
  Trash2,
  X,
} from "lucide-react";
import { clearHostFingerprint, HostConfig } from "../api/tauri";

interface Props {
  hosts: HostConfig[];
  groups: string[];
  onConnect: (host: HostConfig) => void;
  onNewHost: (groupName?: string) => void;
  onEditHost: (host: HostConfig) => void;
  onDeleteHost: (id: string) => Promise<void>;
  onMoveHost: (hostId: string, groupName: string) => Promise<void>;
  onCreateGroup: (name: string) => Promise<void>;
  onRenameGroup: (oldName: string, newName: string) => Promise<void>;
  onDeleteGroup: (name: string) => Promise<void>;
}

type MenuPayload =
  | { kind: "blank" }
  | { kind: "group"; groupName: string }
  | { kind: "host"; host: HostConfig };

type MenuState = MenuPayload & { x: number; y: number };

type DialogState =
  | { kind: "create_group"; value: string }
  | { kind: "rename_group"; oldName: string; value: string }
  | { kind: "delete_group"; name: string }
  | { kind: "delete_host"; host: HostConfig };

export function HostSidebar({
  hosts,
  groups,
  onConnect,
  onNewHost,
  onEditHost,
  onDeleteHost,
  onMoveHost,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
}: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [moveSubOpen, setMoveSubOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState(false);

  const groupedHosts = useMemo(() => {
    const map = new Map<string, HostConfig[]>();
    for (const g of groups) {
      map.set(g, []);
    }
    for (const h of hosts) {
      const g = h.group_name || "默认分组";
      const arr = map.get(g) ?? [];
      arr.push(h);
      map.set(g, arr);
    }
    return Array.from(map.entries());
  }, [hosts, groups]);

  useEffect(() => {
    if (!menu) return;
    const close = () => {
      setMenu(null);
      setMoveSubOpen(false);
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

  const openMenu = (e: React.MouseEvent, payload: MenuPayload) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, window.innerWidth - 196);
    const y = Math.min(e.clientY, window.innerHeight - 240);
    setMoveSubOpen(false);
    setMenu({ x: Math.max(8, x), y: Math.max(8, y), ...payload });
  };

  const toggleGroup = (name: string) => {
    setCollapsed((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const expandAll = () => setCollapsed({});
  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const [name] of groupedHosts) next[name] = true;
    setCollapsed(next);
  };

  const handleDialogSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dialog) return;
    setBusy(true);
    try {
      if (dialog.kind === "create_group") {
        const name = dialog.value.trim();
        if (name) {
          await onCreateGroup(name);
          setCollapsed((prev) => ({ ...prev, [name]: false }));
        }
      } else if (dialog.kind === "rename_group") {
        const name = dialog.value.trim();
        if (name && name !== dialog.oldName) {
          await onRenameGroup(dialog.oldName, name);
        }
      } else if (dialog.kind === "delete_group") {
        await onDeleteGroup(dialog.name);
      } else if (dialog.kind === "delete_host") {
        await onDeleteHost(dialog.host.id);
      }
      setDialog(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex-1 overflow-y-auto p-1.5 space-y-0.5"
      onContextMenu={(e) => openMenu(e, { kind: "blank" })}
    >
      {groupedHosts.map(([groupName, items]) => {
        const isCollapsed = Boolean(collapsed[groupName]);
        return (
          <div key={groupName}>
            {/* 文件夹行：单击展开/收起，右键管理 */}
            <div
              onClick={() => toggleGroup(groupName)}
              onContextMenu={(e) =>
                openMenu(e, { kind: "group", groupName })
              }
              className="group flex cursor-pointer items-center justify-between rounded-md px-1.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800/70"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                )}
                {isCollapsed ? (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                ) : (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                )}
                <span className="truncate">{groupName}</span>
              </div>
              <span className="rounded bg-zinc-800/90 px-1.5 py-0.2 text-[10px] font-mono text-zinc-400">
                {items.length}
              </span>
            </div>

            {/* 文件夹内的主机列表 */}
            {!isCollapsed && (
              <div className="mt-0.5 space-y-0.5 pl-4">
                {items.length === 0 ? (
                  <div className="px-2 py-1.5 text-[11px] text-zinc-600">
                    空文件夹（右键新建主机）
                  </div>
                ) : (
                  items.map((h) => (
                    <div
                      key={h.id}
                      onDoubleClick={() => onConnect(h)}
                      onContextMenu={(e) =>
                        openMenu(e, { kind: "host", host: h })
                      }
                      className="group flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-sm hover:bg-zinc-800/80"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Server className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-zinc-200">
                            {h.name}
                          </div>
                          <div className="truncate text-[11px] text-zinc-500">
                            {h.username}@{h.host}:{h.port}
                          </div>
                        </div>
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDialog({ kind: "delete_host", host: h });
                        }}
                        title="删除主机"
                        className="hidden rounded p-1 text-zinc-500 hover:bg-zinc-700 hover:text-red-400 group-hover:block"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* 右键菜单 */}
      {menu && (
        <div
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 rounded-lg border border-zinc-700/90 bg-zinc-900 py-1 text-xs text-zinc-200 shadow-2xl"
        >
          {menu.kind === "host" ? (
            <>
              <button
                onClick={() => {
                  const target = menu.host;
                  setMenu(null);
                  onConnect(target);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                <Play className="h-3.5 w-3.5" />
                <span>连接主机</span>
              </button>
              <button
                onClick={() => {
                  const target = menu.host;
                  setMenu(null);
                  onEditHost(target);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>编辑主机</span>
              </button>
              <div
                className="relative"
                onMouseEnter={() => setMoveSubOpen(true)}
                onMouseLeave={() => setMoveSubOpen(false)}
              >
                <button className="flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white">
                  <span className="flex items-center gap-2">
                    <FolderInput className="h-3.5 w-3.5" />
                    <span>移动到文件夹</span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                {moveSubOpen && (
                  <div className="absolute left-full top-0 w-36 rounded-lg border border-zinc-700/90 bg-zinc-900 py-1 shadow-2xl">
                    {groups.map((g) => (
                      <button
                        key={g}
                        disabled={g === menu.host.group_name}
                        onClick={() => {
                          const target = menu.host;
                          setMenu(null);
                          onMoveHost(target.id, g);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white disabled:opacity-40"
                      >
                        <Folder className="h-3.5 w-3.5 text-amber-400" />
                        <span className="truncate">{g}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="my-1 border-t border-zinc-800" />
              <button
                onClick={() => {
                  const target = menu.host;
                  setMenu(null);
                  clearHostFingerprint(target.host, target.port).catch(() => {});
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-amber-400 hover:bg-sky-600 hover:text-white"
              >
                <ShieldOff className="h-3.5 w-3.5" />
                <span>重置已信任指纹</span>
              </button>
              <button
                onClick={() => {
                  const target = menu.host;
                  setMenu(null);
                  setDialog({ kind: "delete_host", host: target });
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-red-400 hover:bg-red-600 hover:text-white"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除主机</span>
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  setMenu(null);
                  setDialog({ kind: "create_group", value: "" });
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                <span>新建文件夹</span>
              </button>
              <button
                onClick={() => {
                  const group =
                    menu.kind === "group" ? menu.groupName : undefined;
                  setMenu(null);
                  onNewHost(group);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>
                  {menu.kind === "group" ? "在此新建主机" : "新建 SSH 主机"}
                </span>
              </button>

              {menu.kind === "group" && (
                <>
                  <div className="my-1 border-t border-zinc-800" />
                  <button
                    onClick={() => {
                      const name = menu.groupName;
                      setMenu(null);
                      setDialog({
                        kind: "rename_group",
                        oldName: name,
                        value: name,
                      });
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>重命名文件夹</span>
                  </button>
                  {menu.groupName !== "默认分组" && (
                    <button
                      onClick={() => {
                        const name = menu.groupName;
                        setMenu(null);
                        setDialog({ kind: "delete_group", name });
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-red-400 hover:bg-red-600 hover:text-white"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>删除文件夹</span>
                    </button>
                  )}
                </>
              )}

              <div className="my-1 border-t border-zinc-800" />
              <button
                onClick={() => {
                  setMenu(null);
                  expandAll();
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                <ChevronDown className="h-3.5 w-3.5" />
                <span>全部展开</span>
              </button>
              <button
                onClick={() => {
                  setMenu(null);
                  collapseAll();
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                <ChevronRight className="h-3.5 w-3.5" />
                <span>全部收起</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* 自定义弹窗 */}
      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
          <form
            onSubmit={handleDialogSubmit}
            className="w-full max-w-xs rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-sm shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-semibold text-zinc-100">
                {dialog.kind === "create_group"
                  ? "新建文件夹"
                  : dialog.kind === "rename_group"
                  ? "重命名文件夹"
                  : dialog.kind === "delete_group"
                  ? "删除文件夹"
                  : "删除主机"}
              </h3>
              <button
                type="button"
                onClick={() => setDialog(null)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {(dialog.kind === "create_group" ||
              dialog.kind === "rename_group") && (
              <input
                autoFocus
                required
                value={dialog.value}
                onChange={(e) =>
                  setDialog({ ...dialog, value: e.target.value })
                }
                placeholder="输入文件夹名称，如：生产环境"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-sky-500"
              />
            )}

            {dialog.kind === "delete_group" && (
              <p className="text-xs leading-relaxed text-zinc-300">
                确定删除文件夹{" "}
                <span className="font-semibold text-amber-400">
                  {dialog.name}
                </span>{" "}
                吗？该文件夹内的主机将自动移动到「默认分组」。
              </p>
            )}

            {dialog.kind === "delete_host" && (
              <p className="text-xs leading-relaxed text-zinc-300">
                确定删除主机{" "}
                <span className="font-semibold text-red-400">
                  {dialog.host.name}
                </span>{" "}
                吗？
              </p>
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
                  dialog.kind === "delete_group" ||
                  dialog.kind === "delete_host"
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
    </div>
  );
}
