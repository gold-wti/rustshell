import { useState } from "react";
import { X } from "lucide-react";
import { AuthType, HostConfig, HostInput, TransportMode } from "../api/tauri";

interface Props {
  groups: string[];
  initialGroupName?: string;
  editingHost?: HostConfig | null;
  onClose: () => void;
  onSubmit: (input: HostInput) => Promise<void>;
}

export function HostModal({
  groups,
  initialGroupName,
  editingHost,
  onClose,
  onSubmit,
}: Props) {
  const [name, setName] = useState(editingHost?.name ?? "");
  const [groupName, setGroupName] = useState(
    editingHost?.group_name ?? initialGroupName ?? groups[0] ?? "默认分组"
  );
  const [host, setHost] = useState(editingHost?.host ?? "");
  const [port, setPort] = useState(editingHost?.port ?? 22);
  const [username, setUsername] = useState(editingHost?.username ?? "root");
  const [authType, setAuthType] = useState<AuthType>(
    editingHost?.auth_type ?? "password"
  );
  const [secret, setSecret] = useState("");
  const [keyPath, setKeyPath] = useState(editingHost?.key_path ?? "");
  const [transport, setTransport] = useState<TransportMode>(
    editingHost?.transport ?? "direct"
  );
  const [notes, setNotes] = useState(editingHost?.notes ?? "");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSubmit({
        id: editingHost?.id,
        name: name.trim() || `${username}@${host}`,
        group_name: groupName.trim() || "默认分组",
        host: host.trim(),
        port: Number(port) || 22,
        username: username.trim(),
        auth_type: authType,
        secret: secret || undefined,
        key_path: authType === "key" ? keyPath.trim() : undefined,
        transport,
        notes,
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
        className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-zinc-100">
            {editingHost ? "编辑 SSH 主机" : "新建 SSH 主机"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">名称</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="生产服务器-1"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">文件夹分组</span>
              <input
                list="host-group-options"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
              <datalist id="host-group-options">
                {groups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="col-span-2 block">
              <span className="mb-1 block text-xs text-zinc-400">主机地址 *</span>
              <input
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="192.168.1.10"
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
              <span className="mb-1 block text-xs text-zinc-400">认证方式</span>
              <select
                value={authType}
                onChange={(e) => setAuthType(e.target.value as AuthType)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              >
                <option value="password">密码</option>
                <option value="key">SSH 私钥</option>
              </select>
            </label>
          </div>

          {authType === "key" && (
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">私钥路径 *</span>
              <input
                required
                value={keyPath}
                onChange={(e) => setKeyPath(e.target.value)}
                placeholder="~/.ssh/id_ed25519"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
            </label>
          )}

          <label className="block">
            <span className="mb-1 block text-xs text-zinc-400">
              {authType === "password"
                ? editingHost
                  ? "密码（留空保持原密码不变）"
                  : "密码"
                : "私钥口令（可选）"}
            </span>
            <input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs text-zinc-400">连接通道（预留加速模式）</span>
            <select
              value={transport}
              onChange={(e) => setTransport(e.target.value as TransportMode)}
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
            >
              <option value="direct">直连 TCP</option>
              <option value="quic_accel">QUIC 海外加速（Phase 2）</option>
              <option value="kcp_fec_accel">KCP+FEC 加速（Phase 2）</option>
              <option value="proxy">代理 / 跳板机（Phase 2）</option>
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-xs text-zinc-400">
              主机档案（AI 运维备注，部署后 AI 也会自动记录）
            </span>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="例如：主站目录 /opt/web，Nginx 反代 3000 端口，Docker Compose 部署，勿动 8080 端口"
              className="w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-sky-500"
            />
          </label>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {submitting ? "保存中..." : "保存"}
          </button>
        </div>
      </form>
    </div>
  );
}
