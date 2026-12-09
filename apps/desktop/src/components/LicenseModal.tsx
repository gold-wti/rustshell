import { useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Crown,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  licenseActivate,
  licenseApplyPolicy,
  licenseClear,
  licenseRefreshPolicy,
  LicenseStatus,
} from "../api/tauri";

interface Props {
  status: LicenseStatus;
  onStatusChange: (next: LicenseStatus) => void;
  onCheckUpdate: () => void;
  onClose: () => void;
}

function formatDate(unixSecs?: number | null): string {
  if (!unixSecs || unixSecs <= 0) return "-";
  const d = new Date(unixSecs * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function LicenseModal({
  status,
  onStatusChange,
  onCheckUpdate,
  onClose,
}: Props) {
  const [licenseKey, setLicenseKey] = useState("");
  const [policyJson, setPolicyJson] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleCopyMachineId = async () => {
    try {
      await navigator.clipboard.writeText(status.machine_id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = licenseKey.trim();
    if (!key) {
      setError("请输入以 RS1. 开头的授权激活码");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await licenseActivate(key);
      onStatusChange(next);
      setLicenseKey("");
      setNotice("授权激活成功，权益已立即生效");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await licenseClear();
      onStatusChange(next);
      setNotice("已移除本机激活码");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshPolicy = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await licenseRefreshPolicy();
      onStatusChange(next);
      setNotice(
        next.policy_url_configured
          ? `已同步最新策略（v${next.policy_version}）`
          : "当前版本尚未配置远程策略地址，已沿用本地内置策略"
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleApplyOfflinePolicy = async () => {
    if (!policyJson.trim()) {
      setError("请粘贴已签名的 policy.json 内容");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await licenseApplyPolicy(policyJson.trim());
      onStatusChange(next);
      setPolicyJson("");
      setNotice(`离线策略已生效（v${next.policy_version}，模式：${next.policy_mode}）`);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const hasProGates = status.features.some((f) => f.tier === "pro");

  const planBadge = status.cloud_active
    ? {
        label: "桌面端完整版 + 高级云服务",
        cls: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
        desc: `本地全功能永久免费 · 高级云服务有效期至 ${formatDate(status.cloud_expires_at)}`,
      }
    : !hasProGates
    ? {
        label: "桌面端完整版 · 永久免费",
        cls: "border-sky-500/40 bg-sky-500/10 text-sky-300",
        desc: "所有本地功能永久免费开放，免登录离线可用；云服务上线后基础云同步同样免费，仅高级云服务收费",
      }
    : status.pro_lifetime
    ? {
        label: "Pro 永久买断版",
        cls: "border-amber-500/40 bg-amber-500/10 text-amber-300",
        desc: "已永久解锁所有本地高级功能（离线可用）",
      }
    : status.beta_active
    ? {
        label: "公测限免体验中",
        cls: "border-sky-500/40 bg-sky-500/10 text-sky-300",
        desc: `基础功能永久免费 · 当前公测期高级功能限免至 ${formatDate(status.beta_expires_at)}`,
      }
    : {
        label: "基础免费版",
        cls: "border-zinc-700 bg-zinc-800/60 text-zinc-200",
        desc: "SSH / SFTP / 基础监控 / 加密锁永久免费 · 输入激活码可解锁高级功能",
      };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl"
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Crown className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-zinc-100">授权与权益中心</h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {/* 当前版本卡片 */}
          <div className={`rounded-lg border p-3.5 ${planBadge.cls}`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {status.pro_lifetime ? (
                  <Crown className="h-4 w-4 shrink-0" />
                ) : (
                  <Sparkles className="h-4 w-4 shrink-0" />
                )}
                <span className="text-sm font-semibold">{planBadge.label}</span>
              </div>
              {status.license_id && (
                <button
                  onClick={handleClear}
                  disabled={busy}
                  title="移除本机激活码"
                  className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-300 hover:bg-black/25 disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>移除授权</span>
                </button>
              )}
            </div>
            <p className="mt-1.5 text-[11px] opacity-90">{planBadge.desc}</p>
            {status.user_label && (
              <p className="mt-1 font-mono text-[11px] opacity-80">
                授权归属：{status.user_label} ({status.license_id})
              </p>
            )}
            {status.notice && !status.pro_lifetime && (
              <p className="mt-1.5 border-t border-white/10 pt-1.5 text-[11px] opacity-85">
                {status.notice}
              </p>
            )}
          </div>

          {status.clock_tampered && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 p-2.5 text-[11px] text-red-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                检测到系统时间曾大幅回拨，已启用安全时间保护。请校准本机系统时间后重试。
              </span>
            </div>
          )}

          {/* 云服务年费状态 + 设备指纹 */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <Cloud className="h-3.5 w-3.5 text-sky-400" />
                <span>高级云服务（按年续费）</span>
              </div>
              <div className="mt-1.5 text-xs font-medium text-zinc-100">
                {status.cloud_active ? (
                  <span className="text-emerald-400">
                    有效期内（至 {formatDate(status.cloud_expires_at)}）
                  </span>
                ) : (
                  <span className="text-zinc-400">即将上线（基础云同步免费，高级云服务收费）</span>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>本机设备指纹</span>
                <button
                  onClick={handleCopyMachineId}
                  className="flex items-center gap-1 text-sky-400 hover:text-sky-300"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              </div>
              <div className="mt-1.5 truncate font-mono text-xs text-zinc-200">
                {status.machine_id}
              </div>
            </div>
          </div>

          {/* 权益明细表 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/50">
            <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-[11px] text-zinc-400">
              <span>功能权益状态（所有本地功能永久免费 · 基础云服务免费）</span>
              <span className="font-mono text-[10px] text-zinc-500">
                Policy v{status.policy_version}
              </span>
            </div>
            <div className="divide-y divide-zinc-800/70">
              {status.features.map((f) => (
                <div
                  key={f.feature}
                  className="flex items-center justify-between px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    {f.allowed ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Lock className="h-3.5 w-3.5 text-zinc-500" />
                    )}
                    <span className="text-zinc-200">{f.name}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        f.tier === "cloud"
                          ? "bg-sky-500/15 text-sky-300"
                          : f.tier === "pro"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-zinc-800 text-zinc-400"
                      }`}
                    >
                      {f.tier === "cloud"
                        ? "高级云服务"
                        : f.tier === "pro"
                        ? "Pro 永久"
                        : "永久免费"}
                    </span>
                  </div>
                  <span
                    className={`text-[11px] ${
                      f.allowed ? "text-emerald-400/90" : "text-zinc-500"
                    }`}
                  >
                    {f.reason}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 激活码输入 */}
          <form
            onSubmit={handleActivate}
            className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3"
          >
            <label className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
              <KeyRound className="h-3.5 w-3.5 text-amber-400" />
              <span>输入授权激活码（支持离线验签）</span>
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={licenseKey}
                onChange={(e) => setLicenseKey(e.target.value)}
                placeholder="RS1.eyJsaWNlbnNlX2lkIjoi..."
                className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>激活</span>
              </button>
            </div>
          </form>

          {error && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-300">
              {notice}
            </div>
          )}

          {/* 高级：策略刷新与离线策略导入 */}
          <div className="border-t border-zinc-800 pt-2">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-[11px] text-zinc-500 hover:text-zinc-300"
              >
                {showAdvanced ? "收起策略管理 ▲" : "策略同步与离线策略导入 ▼"}
              </button>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onCheckUpdate();
                  }}
                  className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <span>检查软件更新</span>
                </button>
                <button
                  type="button"
                  onClick={handleRefreshPolicy}
                  disabled={busy}
                  className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>检查远程策略</span>
                </button>
              </div>
            </div>
            {showAdvanced && (
              <div className="mt-2.5 space-y-2">
                <textarea
                  rows={3}
                  value={policyJson}
                  onChange={(e) => setPolicyJson(e.target.value)}
                  placeholder='粘贴已签名的 policy.json（{"payload":"...","signature":"..."}）'
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleApplyOfflinePolicy}
                    disabled={busy}
                    className="rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                  >
                    导入并验签策略
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
