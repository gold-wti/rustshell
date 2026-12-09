import { useMemo, useState } from "react";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import { DockerNetwork, dockerRun } from "../api/tauri";

interface Props {
  sessionId: string;
  initialImage?: string;
  networks: DockerNetwork[];
  onClose: () => void;
  onCreated: () => void;
}

interface PairRow {
  left: string;
  right: string;
}

export function DockerCreateModal({
  sessionId,
  initialImage = "",
  networks,
  onClose,
  onCreated,
}: Props) {
  const [image, setImage] = useState(initialImage);
  const [name, setName] = useState("");
  const [restartPolicy, setRestartPolicy] = useState("unless-stopped");
  const [network, setNetwork] = useState("");
  const [privileged, setPrivileged] = useState(false);
  const [command, setCommand] = useState("");
  const [ports, setPorts] = useState<PairRow[]>([]);
  const [volumes, setVolumes] = useState<PairRow[]>([]);
  const [envs, setEnvs] = useState<PairRow[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const portStrings = useMemo(
    () =>
      ports
        .filter((p) => p.left.trim() && p.right.trim())
        .map((p) => `${p.left.trim()}:${p.right.trim()}`),
    [ports]
  );

  const volumeStrings = useMemo(
    () =>
      volumes
        .filter((v) => v.left.trim() && v.right.trim())
        .map((v) => `${v.left.trim()}:${v.right.trim()}`),
    [volumes]
  );

  const envStrings = useMemo(
    () =>
      envs
        .filter((e) => e.left.trim())
        .map((e) => `${e.left.trim()}=${e.right}`),
    [envs]
  );

  const previewCmd = useMemo(() => {
    const parts = ["docker run -d"];
    if (name.trim()) parts.push(`--name ${name.trim()}`);
    if (restartPolicy) parts.push(`--restart ${restartPolicy}`);
    if (network.trim()) parts.push(`--network ${network.trim()}`);
    if (privileged) parts.push("--privileged");
    portStrings.forEach((p) => parts.push(`-p ${p}`));
    volumeStrings.forEach((v) => parts.push(`-v ${v}`));
    envStrings.forEach((e) => parts.push(`-e "${e}"`));
    parts.push(image.trim() || "<image>");
    if (command.trim()) parts.push(command.trim());
    return parts.join(" ");
  }, [
    name,
    restartPolicy,
    network,
    privileged,
    portStrings,
    volumeStrings,
    envStrings,
    image,
    command,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!image.trim()) {
      setError("请输入镜像名称，例如 nginx:latest");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await dockerRun(sessionId, {
        name: name.trim(),
        image: image.trim(),
        restart_policy: restartPolicy,
        ports: portStrings,
        volumes: volumeStrings,
        envs: envStrings,
        network: network.trim(),
        privileged,
        command: command.trim(),
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <h3 className="text-sm font-semibold text-zinc-100">创建容器</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          {error && (
            <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-400">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-zinc-400">
                镜像 <span className="text-red-400">*</span>
              </label>
              <input
                value={image}
                onChange={(e) => setImage(e.target.value)}
                placeholder="例如 nginx:alpine / redis:7"
                className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 outline-none focus:border-sky-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-zinc-400">容器名称（可选）</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="留空则由 Docker 自动生成"
                className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 outline-none focus:border-sky-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-zinc-400">重启策略</label>
              <select
                value={restartPolicy}
                onChange={(e) => setRestartPolicy(e.target.value)}
                className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              >
                <option value="unless-stopped">unless-stopped（推荐）</option>
                <option value="always">always（总是重启）</option>
                <option value="on-failure">on-failure（失败时重启）</option>
                <option value="no">no（不自动重启）</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-zinc-400">网络</label>
              <select
                value={network}
                onChange={(e) => setNetwork(e.target.value)}
                className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              >
                <option value="">默认网络 (bridge)</option>
                {networks.map((n) => (
                  <option key={n.id} value={n.name}>
                    {n.name} ({n.driver})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 端口映射 */}
          <PairSection
            title="端口映射 (-p)"
            rows={ports}
            onChange={setPorts}
            leftPlaceholder="宿主机端口（如 8080 或 127.0.0.1:8080）"
            rightPlaceholder="容器端口（如 80）"
            separator=":"
          />

          {/* 卷挂载 */}
          <PairSection
            title="目录挂载 (-v)"
            rows={volumes}
            onChange={setVolumes}
            leftPlaceholder="宿主机路径或卷名（如 /data/app）"
            rightPlaceholder="容器内路径（如 /app/data）"
            separator=":"
          />

          {/* 环境变量 */}
          <PairSection
            title="环境变量 (-e)"
            rows={envs}
            onChange={setEnvs}
            leftPlaceholder="变量名（如 TZ）"
            rightPlaceholder="变量值（如 Asia/Shanghai）"
            separator="="
          />

          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <div>
              <label className="mb-1 block text-zinc-400">
                自定义启动命令 CMD（可选）
              </label>
              <input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="例如 sleep infinity 或 redis-server --appendonly yes"
                className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 outline-none focus:border-sky-500"
              />
            </div>
            <label className="flex cursor-pointer items-center gap-2 rounded border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-zinc-300">
              <input
                type="checkbox"
                checked={privileged}
                onChange={(e) => setPrivileged(e.target.checked)}
                className="accent-sky-500"
              />
              <span>特权模式 (--privileged)</span>
            </label>
          </div>

          <div>
            <label className="mb-1 block text-zinc-400">命令预览</label>
            <div className="break-all rounded border border-zinc-800 bg-zinc-950 px-2.5 py-2 font-mono text-[11px] text-sky-300">
              {previewCmd}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-4 py-3 text-xs">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{submitting ? "创建中..." : "创建并启动"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

function PairSection({
  title,
  rows,
  onChange,
  leftPlaceholder,
  rightPlaceholder,
  separator,
}: {
  title: string;
  rows: PairRow[];
  onChange: (next: PairRow[]) => void;
  leftPlaceholder: string;
  rightPlaceholder: string;
  separator: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-zinc-400">{title}</span>
        <button
          type="button"
          onClick={() => onChange([...rows, { left: "", right: "" }])}
          className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-sky-400 hover:bg-sky-500/15"
        >
          <Plus className="h-3 w-3" />
          <span>添加</span>
        </button>
      </div>
      {rows.map((row, idx) => (
        <div key={idx} className="flex items-center gap-1.5">
          <input
            value={row.left}
            onChange={(e) => {
              const next = [...rows];
              next[idx] = { ...row, left: e.target.value };
              onChange(next);
            }}
            placeholder={leftPlaceholder}
            className="flex-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-zinc-100 outline-none focus:border-sky-500"
          />
          <span className="font-mono text-zinc-500">{separator}</span>
          <input
            value={row.right}
            onChange={(e) => {
              const next = [...rows];
              next[idx] = { ...row, right: e.target.value };
              onChange(next);
            }}
            placeholder={rightPlaceholder}
            className="flex-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-zinc-100 outline-none focus:border-sky-500"
          />
          <button
            type="button"
            onClick={() => onChange(rows.filter((_, i) => i !== idx))}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
