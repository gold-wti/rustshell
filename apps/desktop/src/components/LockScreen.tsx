import { useState } from "react";
import {
  AlertTriangle,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  ShieldCheck,
} from "lucide-react";
import { vaultResetAll, VaultStatus, vaultUnlock } from "../api/tauri";

interface Props {
  onUnlocked: (status: VaultStatus) => void;
}

export function LockScreen({ onUnlocked }: Props) {
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetInput, setResetInput] = useState("");
  const [resetting, setResetting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError("请输入启动密码");
      return;
    }
    setUnlocking(true);
    setError(null);
    try {
      const next = await vaultUnlock(password);
      setPassword("");
      onUnlocked(next);
    } catch (err) {
      setError(String(err));
    } finally {
      setUnlocking(false);
    }
  };

  const handleReset = async () => {
    if (resetInput.trim().toUpperCase() !== "RESET") return;
    setResetting(true);
    setError(null);
    try {
      const next = await vaultResetAll();
      setResetOpen(false);
      setResetInput("");
      onUnlocked(next);
    } catch (err) {
      setError(String(err));
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="flex h-screen w-screen flex-col items-center justify-center bg-zinc-950 p-6 text-zinc-100">
      <div className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900/80 p-6 shadow-2xl">
        <div className="mb-5 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="text-base font-semibold text-zinc-100">
            RustShell 已锁定
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            本地主机、凭据、SSH 指纹与数据库配置均已全量加密，请输入启动密码解锁
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {error}
            </div>
          )}

          <div className="relative">
            <input
              autoFocus
              type={showPwd ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入启动密码..."
              disabled={unlocking}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 py-2 pl-3 pr-9 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => setShowPwd((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
            >
              {showPwd ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          </div>

          <button
            type="submit"
            disabled={unlocking || !password}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {unlocking ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在验证并解密...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="h-4 w-4" />
                <span>解锁进入</span>
              </>
            )}
          </button>
        </form>

        <div className="mt-5 border-t border-zinc-800 pt-3 text-center">
          <button
            type="button"
            onClick={() => setResetOpen(true)}
            className="text-[11px] text-zinc-500 hover:text-red-400"
          >
            忘记密码？清空本地加密数据并重置
          </button>
        </div>
      </div>

      {resetOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-xl border border-red-500/30 bg-zinc-900 p-4 text-xs shadow-2xl">
            <div className="flex items-center gap-2 text-sm font-semibold text-red-400">
              <AlertTriangle className="h-4 w-4" />
              <span>危险操作：清空所有本地数据</span>
            </div>
            <p className="mt-2 leading-relaxed text-zinc-400">
              由于采用端到端信封加密，软件不保存明文密码，忘记密码后无法找回任何数据。重置将永久删除所有主机配置、密钥、SSH 指纹、数据库连接与 MCP 配置。
            </p>
            <div className="mt-3">
              <label className="mb-1 block text-zinc-400">
                请输入 <strong className="font-mono text-red-400">RESET</strong>{" "}
                以确认清空：
              </label>
              <input
                value={resetInput}
                onChange={(e) => setResetInput(e.target.value)}
                placeholder="RESET"
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 outline-none focus:border-red-500"
              />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setResetOpen(false);
                  setResetInput("");
                }}
                className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                type="button"
                disabled={
                  resetting || resetInput.trim().toUpperCase() !== "RESET"
                }
                onClick={handleReset}
                className="flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-1.5 font-medium text-white hover:bg-red-500 disabled:opacity-40"
              >
                {resetting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>确认清空并重置</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
