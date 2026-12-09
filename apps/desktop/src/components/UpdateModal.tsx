import { useEffect, useState } from "react";
import {
  ArrowDownCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

interface Props {
  initialUpdate: Update | null;
  onUpdateFound: (update: Update | null) => void;
  onClose: () => void;
}

export function UpdateModal({ initialUpdate, onUpdateFound, onClose }: Props) {
  const [currentVersion, setCurrentVersion] = useState<string>("0.1.0");
  const [update, setUpdate] = useState<Update | null>(initialUpdate);
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState<number | null>(null);
  const [installed, setInstalled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getVersion()
      .then(setCurrentVersion)
      .catch(() => {});
  }, []);

  const handleCheck = async () => {
    setChecking(true);
    setError(null);
    try {
      const res = await check();
      setUpdate(res);
      onUpdateFound(res);
    } catch (err) {
      setError(`检查更新失败：${String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!initialUpdate) {
      handleCheck();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDownloadAndInstall = async () => {
    if (!update) return;
    setDownloading(true);
    setError(null);
    setDownloadedBytes(0);
    setTotalBytes(null);
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          setTotalBytes(event.data.contentLength ?? null);
        } else if (event.event === "Progress") {
          setDownloadedBytes((prev) => prev + event.data.chunkLength);
        } else if (event.event === "Finished") {
          setInstalled(true);
        }
      });
      setInstalled(true);
      await relaunch();
    } catch (err) {
      setError(`下载或安装更新失败：${String(err)}`);
    } finally {
      setDownloading(false);
    }
  };

  const progressPct =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ArrowDownCircle className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">软件更新</h2>
          </div>
          <button
            onClick={onClose}
            disabled={downloading}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-xs">
          <div className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-3.5 py-2.5">
            <span className="text-zinc-400">当前版本</span>
            <span className="font-mono text-zinc-100">v{currentVersion}</span>
          </div>

          {checking ? (
            <div className="flex items-center justify-center gap-2 py-6 text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              <span>正在检查最新版本...</span>
            </div>
          ) : update ? (
            <div className="space-y-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-emerald-300">
                  发现新版本 v{update.version}
                </span>
                {update.date && (
                  <span className="text-[11px] text-emerald-200/70">
                    {update.date.slice(0, 10)}
                  </span>
                )}
              </div>
              {update.body && (
                <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-md bg-black/25 p-2.5 text-[11px] leading-relaxed text-zinc-200">
                  {update.body}
                </div>
              )}

              {downloading && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-emerald-200">
                    <span>正在下载并校验 Ed25519 安装包签名...</span>
                    <span className="font-mono">
                      {progressPct !== null
                        ? `${progressPct}%`
                        : `${(downloadedBytes / 1024 / 1024).toFixed(1)} MB`}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      className="h-full bg-emerald-400 transition-all"
                      style={{ width: `${progressPct ?? 35}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                {installed ? (
                  <button
                    onClick={() => relaunch()}
                    className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>立即重启应用</span>
                  </button>
                ) : (
                  <button
                    onClick={handleDownloadAndInstall}
                    disabled={downloading}
                    className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {downloading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ArrowDownCircle className="h-3.5 w-3.5" />
                    )}
                    <span>{downloading ? "更新中..." : "立即下载并重启更新"}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 py-5 text-center">
              <CheckCircle2 className="h-7 w-7 text-emerald-400" />
              <p className="text-sm font-medium text-zinc-100">当前已是最新版本</p>
              <p className="text-[11px] text-zinc-500">
                更新源：rustshell.0800888.xyz
              </p>
              <button
                onClick={handleCheck}
                className="mt-1 flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>重新检查</span>
              </button>
            </div>
          )}

          {error && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
