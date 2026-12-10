import {
  FolderOpen,
  HelpCircle,
  Lock,
  LogIn,
  PanelRight,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { VaultStatus } from "../api/tauri";

interface SettingsHubProps {
  mcpRunning: boolean;
  vault: VaultStatus;
  bottomOpen: boolean;
  aiPanelOpen: boolean;
  onToggleBottom: () => void;
  onToggleAiPanel: () => void;
  onOpenMcp: () => void;
  onOpenSecurity: () => void;
  onLockNow: () => void;
  onClose: () => void;
}

export function SettingsHubModal({
  mcpRunning,
  vault,
  bottomOpen,
  aiPanelOpen,
  onToggleBottom,
  onToggleAiPanel,
  onOpenMcp,
  onOpenSecurity,
  onLockNow,
  onClose,
}: SettingsHubProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 text-xs shadow-2xl">
        <div className="flex h-11 items-center justify-between border-b border-zinc-800 px-4">
          <span className="text-sm font-semibold text-zinc-100">设置</span>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2.5 p-4">
          {/* MCP 服务设置 */}
          <button
            onClick={() => {
              onClose();
              onOpenMcp();
            }}
            className="flex w-full items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5 text-left hover:border-zinc-700 hover:bg-zinc-800/60"
          >
            <div className="flex items-center gap-2.5">
              <Sparkles className="h-4 w-4 text-sky-400" />
              <div>
                <div className="font-medium text-zinc-100">MCP 服务与 AI 权限</div>
                <div className="text-[10px] text-zinc-400">
                  启停本地 MCP Server、管理 Token 与细粒度权限
                </div>
              </div>
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] ${
                mcpRunning
                  ? "bg-emerald-500/15 text-emerald-400"
                  : "bg-zinc-800 text-zinc-400"
              }`}
            >
              {mcpRunning ? "运行中" : "已停止"}
            </span>
          </button>

          {/* 安全与加密锁 */}
          <button
            onClick={() => {
              onClose();
              onOpenSecurity();
            }}
            className="flex w-full items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5 text-left hover:border-zinc-700 hover:bg-zinc-800/60"
          >
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <div>
                <div className="font-medium text-zinc-100">安全与启动密码</div>
                <div className="text-[10px] text-zinc-400">
                  抗量子传输、本地 AES-256 加密与自动锁定
                </div>
              </div>
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] ${
                vault.password_enabled
                  ? "bg-sky-500/15 text-sky-400"
                  : "bg-zinc-800 text-zinc-400"
              }`}
            >
              {vault.password_enabled ? "已开启锁" : "未设密码"}
            </span>
          </button>

          {vault.password_enabled && (
            <button
              onClick={() => {
                onClose();
                onLockNow();
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 py-2 text-amber-300 hover:bg-amber-500/20"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>立即锁定软件并清除内存密钥</span>
            </button>
          )}

          {/* 界面面板开关 */}
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 space-y-2">
            <div className="text-[11px] font-medium text-zinc-400">工作区面板</div>
            <label className="flex cursor-pointer items-center justify-between py-0.5">
              <span className="flex items-center gap-2 text-zinc-200">
                <FolderOpen className="h-3.5 w-3.5 text-zinc-400" />
                <span>底部文件面板 (SFTP)</span>
              </span>
              <input
                type="checkbox"
                checked={bottomOpen}
                onChange={onToggleBottom}
                className="accent-sky-500"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between py-0.5">
              <span className="flex items-center gap-2 text-zinc-200">
                <PanelRight className="h-3.5 w-3.5 text-zinc-400" />
                <span>右侧 AI 操作动态流</span>
              </span>
              <input
                type="checkbox"
                checked={aiPanelOpen}
                onChange={onToggleAiPanel}
                className="accent-sky-500"
              />
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HelpModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 text-xs shadow-2xl">
        <div className="flex h-11 items-center justify-between border-b border-zinc-800 px-4">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4 text-sky-400" />
            <span className="text-sm font-semibold text-zinc-100">帮助与快速上手</span>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4 text-zinc-300 leading-relaxed">
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
            <div className="mb-1.5 font-medium text-zinc-100">1. 连接 AI 客户端（MCP）</div>
            <p className="text-[11px] text-zinc-400">
              在「设置 → MCP 服务与 AI 权限」中启动服务并复制 JSON 配置，粘贴到 Claude / Cursor / Antigravity 等客户端即可直接安全运维，密码与私钥绝不离开本地。
            </p>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
            <div className="mb-1.5 font-medium text-zinc-100">2. 内置 4 大低 Token 运维工具</div>
            <ul className="space-y-1 font-mono text-[10px] text-zinc-400">
              <li>
                <span className="text-sky-300">server</span>：主机列表、一键体检、磁盘占用与内网端口转发隧道
              </li>
              <li>
                <span className="text-sky-300">exec</span>：单机/多机并发执行、stdin 确认与后台长任务轮询
              </li>
              <li>
                <span className="text-sky-300">file</span>：切片读取、局部 Patch（自动备份回滚）、sudo 提权与打包上传
              </li>
              <li>
                <span className="text-sky-300">service</span>：Docker / Compose / Systemd / Crontab 状态与过滤日志
              </li>
            </ul>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
            <div className="mb-1.5 font-medium text-zinc-100">3. 常用快捷键</div>
            <div className="grid grid-cols-2 gap-1.5 text-[11px] text-zinc-400">
              <span><code className="text-zinc-200">⌘/Ctrl + F</code> 终端内搜索</span>
              <span><code className="text-zinc-200">⌘/Ctrl + S</code> 保存 SFTP 文本</span>
              <span><code className="text-zinc-200">右键标签</code> 复制/重连/断开</span>
              <span><code className="text-zinc-200">点击磁盘条</code> 展开全部分区</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function LoginModal({
  onClose,
  onOpenUpgrade,
}: {
  onClose: () => void;
  onOpenUpgrade: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
      <div className="w-full max-w-sm overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 text-xs shadow-2xl">
        <div className="flex h-11 items-center justify-between border-b border-zinc-800 px-4">
          <div className="flex items-center gap-2">
            <LogIn className="h-4 w-4 text-sky-400" />
            <span className="text-sm font-semibold text-zinc-100">账号登录</span>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-sky-500/15 text-sky-400">
            <LogIn className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <div className="text-sm font-medium text-zinc-100">云账号体系即将开放</div>
            <p className="text-[11px] leading-relaxed text-zinc-400">
              当前版本所有主机与凭据均采用本地端到端加密存储，无需登录即可完整使用。多设备加密云同步上线后可在此登录。
            </p>
          </div>
          <div className="flex gap-2 pt-1">
            <button
              onClick={onClose}
              className="flex-1 rounded-md border border-zinc-700 bg-zinc-800 py-1.5 text-zinc-200 hover:bg-zinc-700"
            >
              知道了
            </button>
            <button
              onClick={() => {
                onClose();
                onOpenUpgrade();
              }}
              className="flex-1 rounded-md bg-sky-600 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              查看授权与升级
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
