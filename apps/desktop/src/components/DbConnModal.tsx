import { useState } from "react";
import { X } from "lucide-react";
import {
  DbConnectionConfig,
  DbConnectionInput,
  DbType,
  HostConfig,
} from "../api/tauri";

interface Props {
  sshHosts: HostConfig[];
  editing?: DbConnectionConfig | null;
  onClose: () => void;
  onSubmit: (input: DbConnectionInput) => Promise<void>;
}

const DEFAULT_PORTS: Record<DbType, number> = {
  mysql: 3306,
  postgres: 5432,
  redis: 6379,
};

export function DbConnModal({ sshHosts, editing, onClose, onSubmit }: Props) {
  const [name, setName] = useState(editing?.name ?? "");
  const [dbType, setDbType] = useState<DbType>(editing?.db_type ?? "mysql");
  const [host, setHost] = useState(editing?.host ?? "127.0.0.1");
  const [port, setPort] = useState(editing?.port ?? 3306);
  const [username, setUsername] = useState(editing?.username ?? "root");
  const [password, setPassword] = useState("");
  const [defaultDb, setDefaultDb] = useState(editing?.default_db ?? "");
  const [sshHostId, setSshHostId] = useState(editing?.ssh_host_id ?? "");
  const [submitting, setSubmitting] = useState(false);

  const handleTypeChange = (next: DbType) => {
    setDbType(next);
    if (!editing) {
      setPort(DEFAULT_PORTS[next]);
      if (next === "postgres" && username === "root") {
        setUsername("postgres");
      } else if (next === "mysql" && username === "postgres") {
        setUsername("root");
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSubmit({
        id: editing?.id,
        name: name.trim() || `${dbType.toUpperCase()}@${host}`,
        db_type: dbType,
        host: host.trim(),
        port: Number(port) || DEFAULT_PORTS[dbType],
        username: username.trim(),
        password: password || undefined,
        default_db: defaultDb.trim() || undefined,
        ssh_host_id: sshHostId || undefined,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-5 text-sm shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-zinc-100">
            {editing ? "编辑数据库连接" : "新建数据库连接"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">连接名称</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="生产 MySQL"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">数据库类型</span>
              <select
                value={dbType}
                onChange={(e) => handleTypeChange(e.target.value as DbType)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              >
                <option value="mysql">MySQL / MariaDB</option>
                <option value="postgres">PostgreSQL</option>
                <option value="redis" disabled>
                  Redis（Phase 2）
                </option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="col-span-2 block">
              <span className="mb-1 block text-xs text-zinc-400">
                数据库地址 *
              </span>
              <input
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="127.0.0.1"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">端口</span>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">用户名 *</span>
              <input
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">
                {editing ? "密码（留空保持不变）" : "密码"}
              </span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-xs text-zinc-400">
              默认数据库（可选）
            </span>
            <input
              value={defaultDb}
              onChange={(e) => setDefaultDb(e.target.value)}
              placeholder={dbType === "postgres" ? "postgres" : "留空查看全部库"}
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs text-zinc-400">
              SSH 隧道主机（可选，选填后自动安全穿透内网）
            </span>
            <select
              value={sshHostId}
              onChange={(e) => setSshHostId(e.target.value)}
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
            >
              <option value="">直连（不走 SSH 隧道）</option>
              {sshHosts.map((h) => (
                <option key={h.id} value={h.id}>
                  通过 SSH：{h.name} ({h.host})
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {submitting ? "保存中..." : "保存"}
          </button>
        </div>
      </form>
    </div>
  );
}
