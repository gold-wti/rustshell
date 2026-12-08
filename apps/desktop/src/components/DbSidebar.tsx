import { useEffect, useState } from "react";
import {
  Database,
  Link2,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { DbConnectionConfig, HostConfig } from "../api/tauri";

interface Props {
  connections: DbConnectionConfig[];
  sshHosts: HostConfig[];
  onOpen: (conn: DbConnectionConfig) => void;
  onNew: () => void;
  onEdit: (conn: DbConnectionConfig) => void;
  onDelete: (id: string) => Promise<void>;
}

export function DbSidebar({
  connections,
  sshHosts,
  onOpen,
  onNew,
  onEdit,
  onDelete,
}: Props) {
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    conn: DbConnectionConfig | null;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DbConnectionConfig | null>(
    null
  );

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);

  const sshNameMap = new Map(sshHosts.map((h) => [h.id, h.name]));

  return (
    <div
      className="flex-1 overflow-y-auto p-1.5 space-y-1"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({
          x: Math.min(e.clientX, window.innerWidth - 170),
          y: Math.min(e.clientY, window.innerHeight - 160),
          conn: null,
        });
      }}
    >
      {connections.length === 0 ? (
        <div className="px-3 py-8 text-center text-xs text-zinc-500">
          暂无数据库连接
          <br />
          点击右上角「+」或右键新建
        </div>
      ) : (
        connections.map((c) => {
          const sshName = c.ssh_host_id ? sshNameMap.get(c.ssh_host_id) : null;
          return (
            <div
              key={c.id}
              onDoubleClick={() => onOpen(c)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({
                  x: Math.min(e.clientX, window.innerWidth - 170),
                  y: Math.min(e.clientY, window.innerHeight - 160),
                  conn: c,
                });
              }}
              className="group flex cursor-pointer items-center justify-between rounded-md px-2 py-2 hover:bg-zinc-800/80"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Database
                  className={`h-4 w-4 shrink-0 ${
                    c.db_type === "postgres"
                      ? "text-indigo-400"
                      : "text-amber-400"
                  }`}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-zinc-200">
                      {c.name}
                    </span>
                    <span className="shrink-0 rounded bg-zinc-800 px-1 py-0.2 font-mono text-[9px] uppercase text-zinc-400">
                      {c.db_type === "postgres" ? "PG" : "MySQL"}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[10px] text-zinc-500">
                    {c.host}:{c.port}
                  </div>
                  {sshName && (
                    <div className="mt-0.5 flex items-center gap-1 text-[10px] text-sky-400/90">
                      <Link2 className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">SSH: {sshName}</span>
                    </div>
                  )}
                </div>
              </div>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleteTarget(c);
                }}
                title="删除连接"
                className="hidden rounded p-1 text-zinc-500 hover:bg-zinc-700 hover:text-red-400 group-hover:block"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })
      )}

      {menu && (
        <div
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-40 rounded-lg border border-zinc-700 bg-zinc-900 py-1 text-xs text-zinc-200 shadow-2xl"
        >
          {menu.conn ? (
            <>
              <button
                onClick={() => {
                  const target = menu.conn!;
                  setMenu(null);
                  onOpen(target);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                <Play className="h-3.5 w-3.5" />
                <span>打开连接</span>
              </button>
              <button
                onClick={() => {
                  const target = menu.conn!;
                  setMenu(null);
                  onEdit(target);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>编辑配置</span>
              </button>
              <div className="my-1 border-t border-zinc-800" />
              <button
                onClick={() => {
                  const target = menu.conn!;
                  setMenu(null);
                  setDeleteTarget(target);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-red-400 hover:bg-red-600 hover:text-white"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除连接</span>
              </button>
            </>
          ) : (
            <button
              onClick={() => {
                setMenu(null);
                onNew();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sky-600 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建数据库连接</span>
            </button>
          )}
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
          <div className="w-full max-w-xs rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-xs shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-semibold text-zinc-100">删除数据库连接</span>
              <button
                onClick={() => setDeleteTarget(null)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mb-4 text-zinc-300">
              确定删除数据库配置{" "}
              <span className="font-semibold text-red-400">
                {deleteTarget.name}
              </span>{" "}
              吗？
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="rounded px-3 py-1.5 text-zinc-400 hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                onClick={async () => {
                  const id = deleteTarget.id;
                  setDeleteTarget(null);
                  await onDelete(id);
                }}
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
