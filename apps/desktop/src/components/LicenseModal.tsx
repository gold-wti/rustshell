import {
  CheckCircle2,
  Cloud,
  Crown,
  Lock,
  LogIn,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";

interface Props {
  onOpenLogin: () => void;
  onCheckUpdate: () => void;
  onClose: () => void;
}

const FREE_FEATURES = [
  {
    name: "抗量子 SSH 终端 & 多主机管理",
    desc: "优先协商 ML-KEM-768 + X25519 抗量子加密，本地 AES-256 全量加密落盘",
  },
  {
    name: "内置低 Token MCP Server",
    desc: "server / exec / file / service 四大 AI 运维工具，支持 sudo、后台长任务与内网隧道",
  },
  {
    name: "实时监控 & AI 操作动态流",
    desc: "CPU 细分、内存缓存、磁盘 IO/Inode、异常告警与右侧 AI 操作实时回溯",
  },
  {
    name: "同连接 SFTP 文件管理 & 打包传输",
    desc: "目录浏览、文本编辑、权限修改及 tar+gz 流式打包上传/下载",
  },
];

const CLOUD_FEATURES = [
  {
    name: "多设备端到端加密云同步",
    desc: "主机配置与分组跨设备同步",
  },
  {
    name: "海外服务器加速节点",
    desc: "低延迟中继加速，大幅降低跨国 SSH 与 AI 运维往返耗时",
  },
];

export function LicenseModal({ onOpenLogin, onCheckUpdate, onClose }: Props) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 text-xs shadow-2xl">
        {/* 顶栏 */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 px-4">
          <div className="flex items-center gap-2">
            <Crown className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              升级与云服务
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {/* 定位说明 */}
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-sky-300">
              <Sparkles className="h-4 w-4" />
              <span>AI 运维工作台 · 本地功能永久免费</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-sky-200/80">
              桌面端全部本地能力永久免费。
            </p>
          </div>

          {/* 免费本地能力 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60">
            <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
              <span className="flex items-center gap-1.5 font-medium text-zinc-200">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span>本地完整能力</span>
              </span>
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                永久免费
              </span>
            </div>
            <div className="divide-y divide-zinc-800/60">
              {FREE_FEATURES.map((f) => (
                <div key={f.name} className="flex items-start gap-2.5 px-3 py-2.5">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-zinc-100">{f.name}</div>
                    <div className="mt-0.5 text-[10px] text-zinc-400">
                      {f.desc}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 未来云服务 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60">
            <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
              <span className="flex items-center gap-1.5 font-medium text-zinc-200">
                <Cloud className="h-3.5 w-3.5 text-sky-400" />
                <span>云服务权益</span>
              </span>
              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                登录账号校验 · 即将上线
              </span>
            </div>
            <div className="divide-y divide-zinc-800/60">
              {CLOUD_FEATURES.map((f) => (
                <div key={f.name} className="flex items-start gap-2.5 px-3 py-2.5">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-zinc-200">{f.name}</div>
                    <div className="mt-0.5 text-[10px] text-zinc-500">
                      {f.desc}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 底部操作 */}
          <div className="flex items-center justify-between border-t border-zinc-800 pt-3">
            <button
              onClick={() => {
                onClose();
                onOpenLogin();
              }}
              className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>登录账号</span>
            </button>

            <button
              onClick={() => {
                onClose();
                onCheckUpdate();
              }}
              className="flex items-center gap-1 rounded px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>检查软件更新</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
