import { useState } from "react";
import {
  AlertTriangle,
  Clock,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
  ShieldOff,
  X,
} from "lucide-react";
import {
  vaultChangePassword,
  vaultDisablePassword,
  vaultEnablePassword,
  vaultSetAutoLock,
  VaultStatus,
} from "../api/tauri";

interface Props {
  status: VaultStatus;
  onStatusChange: (next: VaultStatus) => void;
  onLockNow: () => void;
  onClose: () => void;
}

const AUTO_LOCK_OPTIONS = [
  { value: 0, label: "不自动锁定" },
  { value: 5, label: "闲置 5 分钟后自动锁定" },
  { value: 15, label: "闲置 15 分钟后自动锁定" },
  { value: 30, label: "闲置 30 分钟后自动锁定" },
  { value: 60, label: "闲置 60 分钟后自动锁定" },
];

export function SecurityModal({
  status,
  onStatusChange,
  onLockNow,
  onClose,
}: Props) {
  const [mode, setMode] = useState<"main" | "change" | "disable">("main");
  const [oldPwd, setOldPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const resetInputs = () => {
    setOldPwd("");
    setNewPwd("");
    setConfirmPwd("");
    setError(null);
  };

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPwd.length < 4) {
      setError("启动密码至少需要 4 个字符");
      return;
    }
    if (newPwd !== confirmPwd) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await vaultEnablePassword(newPwd);
      onStatusChange(next);
      resetInputs();
      setNotice("已开启启动密码并清除磁盘明文密钥");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oldPwd) {
      setError("请输入当前启动密码");
      return;
    }
    if (newPwd.length < 4) {
      setError("新密码至少需要 4 个字符");
      return;
    }
    if (newPwd !== confirmPwd) {
      setError("两次输入的新密码不一致");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await vaultChangePassword(oldPwd, newPwd);
      onStatusChange(next);
      resetInputs();
      setMode("main");
      setNotice("启动密码已更新");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oldPwd) {
      setError("请输入当前启动密码以确认关闭");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await vaultDisablePassword(oldPwd);
      onStatusChange(next);
      resetInputs();
      setMode("main");
      setNotice("已关闭启动密码（数据仍保持全量加密存储）");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAutoLockChange = async (minutes: number) => {
    setError(null);
    try {
      const next = await vaultSetAutoLock(minutes);
      onStatusChange(next);
      setNotice(
        minutes === 0
          ? "已关闭闲置自动锁定"
          : `已设置闲置 ${minutes} 分钟后自动锁定`
      );
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 text-xs shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-zinc-100">
              数据加密与启动锁
            </h3>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-4">
          {/* 当前安全状态卡片 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">本地存储保护</span>
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                AES-256-GCM 全量加密
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between">
              <span className="text-zinc-400">启动密码锁</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  status.password_enabled
                    ? "bg-sky-500/15 text-sky-400"
                    : "bg-zinc-800 text-zinc-400"
                }`}
              >
                {status.password_enabled ? "已开启（Argon2id 信封保护）" : "未开启"}
              </span>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
              SSH 传输优先协商 NIST FIPS 203 抗量子混合密钥交换（ML-KEM-768 + X25519）；本地主机名、IP、用户名、密码/私钥、SSH 指纹与 MCP Token 均采用抗量子级 AES-256-GCM + Argon2id 全量加密落盘。开启启动密码后，无密码将无法解密任何信息。
            </p>
          </div>

          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-red-400">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-emerald-400">
              {notice}
            </div>
          )}

          {!status.password_enabled ? (
            <form onSubmit={handleEnable} className="space-y-3">
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 p-2.5 text-[11px] text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  请牢记启动密码！开启后磁盘上的明文密钥会被立即擦除，忘记密码将无法恢复数据（只能清空重置）。
                </span>
              </div>
              <div>
                <label className="mb-1 block text-zinc-400">
                  设置启动密码（至少 4 位）
                </label>
                <input
                  type="password"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  placeholder="输入启动密码"
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-zinc-400">确认启动密码</label>
                <input
                  type="password"
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  placeholder="再次输入启动密码"
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 py-2 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Lock className="h-3.5 w-3.5" />
                )}
                <span>开启启动密码</span>
              </button>
            </form>
          ) : mode === "main" ? (
            <div className="space-y-3">
              <div>
                <label className="mb-1.5 flex items-center gap-1.5 text-zinc-300">
                  <Clock className="h-3.5 w-3.5 text-sky-400" />
                  <span>闲置自动锁定</span>
                </label>
                <select
                  value={status.auto_lock_minutes}
                  onChange={(e) => handleAutoLockChange(Number(e.target.value))}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-zinc-100 outline-none focus:border-sky-500"
                >
                  {AUTO_LOCK_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  onClick={() => {
                    onClose();
                    onLockNow();
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 py-2 font-medium text-white hover:bg-sky-500"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>立即锁定</span>
                </button>
                <button
                  onClick={() => {
                    resetInputs();
                    setMode("change");
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 py-2 text-zinc-200 hover:bg-zinc-700"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>修改密码</span>
                </button>
              </div>

              <button
                onClick={() => {
                  resetInputs();
                  setMode("disable");
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-red-500/25 bg-red-500/10 py-2 text-red-400 hover:bg-red-500/20"
              >
                <ShieldOff className="h-3.5 w-3.5" />
                <span>关闭启动密码</span>
              </button>
            </div>
          ) : mode === "change" ? (
            <form onSubmit={handleChange} className="space-y-3">
              <div>
                <label className="mb-1 block text-zinc-400">当前密码</label>
                <input
                  autoFocus
                  type="password"
                  value={oldPwd}
                  onChange={(e) => setOldPwd(e.target.value)}
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-zinc-400">
                  新密码（至少 4 位）
                </label>
                <input
                  type="password"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-zinc-400">确认新密码</label>
                <input
                  type="password"
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    resetInputs();
                    setMode("main");
                  }}
                  className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800"
                >
                  返回
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>确认修改</span>
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleDisable} className="space-y-3">
              <p className="text-zinc-400">
                关闭后，打开软件时将不再要求输入启动密码（本地数据仍保持加密存储）。请输入当前启动密码以确认：
              </p>
              <input
                autoFocus
                type="password"
                value={oldPwd}
                onChange={(e) => setOldPwd(e.target.value)}
                placeholder="输入当前启动密码"
                className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none focus:border-sky-500"
              />
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    resetInputs();
                    setMode("main");
                  }}
                  className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800"
                >
                  返回
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-1.5 font-medium text-white hover:bg-red-500 disabled:opacity-50"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>确认关闭</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
