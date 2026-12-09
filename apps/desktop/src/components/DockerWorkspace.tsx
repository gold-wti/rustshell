import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Box,
  ChevronDown,
  Download,
  FileCode2,
  FolderOpen,
  HardDrive,
  Info,
  Layers,
  LayoutGrid,
  LayoutList,
  Loader2,
  MoreHorizontal,
  Network,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  Settings,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  dockerBatchAction,
  dockerComposeAction,
  DockerComposeAction,
  DockerComposeProject,
  DockerContainer,
  DockerContainerAction,
  DockerContainerStat,
  dockerCreateNetwork,
  dockerCreateVolume,
  dockerEnsureDir,
  DockerImage,
  dockerListCompose,
  dockerListImages,
  dockerListNetworks,
  dockerListVolumes,
  DockerNetwork,
  dockerOverview,
  DockerOverview,
  dockerPruneContainers,
  dockerPruneImages,
  dockerPruneNetworks,
  dockerPruneVolumes,
  dockerPullImage,
  dockerRemoveImage,
  dockerRemoveNetwork,
  dockerRemoveVolume,
  dockerRename,
  dockerRestartDaemon,
  dockerStats,
  DockerVolume,
  opsDockerList,
  sftpReadText,
  sftpWriteText,
} from "../api/tauri";
import { TerminalTab } from "../stores/appStore";
import { LogViewerModal } from "./LogViewerModal";
import { DockerCreateModal } from "./DockerCreateModal";
import { DockerInspectModal } from "./DockerInspectModal";

interface Props {
  tab: TerminalTab;
  active: boolean;
  liveSessionId?: string;
  onEnterContainer?: (containerId: string, containerName: string) => void;
  onOpenSftp?: (path: string) => void;
}

type SubTab =
  | "overview"
  | "containers"
  | "compose"
  | "images"
  | "networks"
  | "volumes"
  | "config";

type StatusFilter = "all" | "running" | "stopped";

const DAEMON_JSON_PATH = "/etc/docker/daemon.json";

const DEFAULT_COMPOSE_TEMPLATE = `services:
  app:
    image: nginx:alpine
    restart: unless-stopped
    ports:
      - "8080:80"
`;

export function DockerWorkspace({
  tab,
  active,
  liveSessionId,
  onEnterContainer,
  onOpenSftp,
}: Props) {
  const sessionId = liveSessionId ?? tab.parentSessionId;

  const [subTab, setSubTab] = useState<SubTab>("containers");
  const [available, setAvailable] = useState(true);
  const [unavailableMsg, setUnavailableMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Containers
  const [containers, setContainers] = useState<DockerContainer[]>([]);
  const [statsMap, setStatsMap] = useState<Record<string, DockerContainerStat>>(
    {}
  );
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [viewMode, setViewMode] = useState<"table" | "card">("table");
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [moreMenu, setMoreMenu] = useState<{
    container: DockerContainer;
    x: number;
    y: number;
  } | null>(null);

  // Other tabs
  const [images, setImages] = useState<DockerImage[]>([]);
  const [pullImageName, setPullImageName] = useState("");
  const [composeAvailable, setComposeAvailable] = useState(true);
  const [composeMsg, setComposeMsg] = useState<string | null>(null);
  const [composeProjects, setComposeProjects] = useState<
    DockerComposeProject[]
  >([]);
  const [networks, setNetworks] = useState<DockerNetwork[]>([]);
  const [newNetName, setNewNetName] = useState("");
  const [newNetDriver, setNewNetDriver] = useState("bridge");
  const [volumes, setVolumes] = useState<DockerVolume[]>([]);
  const [newVolName, setNewVolName] = useState("");
  const [overview, setOverview] = useState<DockerOverview | null>(null);

  // Daemon config (/etc/docker/daemon.json)
  const [daemonConfig, setDaemonConfig] = useState("{\n}\n");
  const [daemonSaving, setDaemonSaving] = useState(false);

  // Modals (React custom modals — never use window.confirm/prompt on macOS WKWebView)
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);
  const [renameDialog, setRenameDialog] = useState<{
    id: string;
    oldName: string;
    value: string;
  } | null>(null);
  const [logTarget, setLogTarget] = useState<{
    target: string;
    title: string;
  } | null>(null);
  const [inspectTarget, setInspectTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createInitialImage, setCreateInitialImage] = useState("");
  const [yamlModal, setYamlModal] = useState<{
    projectName: string;
    path: string;
    content: string;
    saving: boolean;
  } | null>(null);
  const [newComposeModal, setNewComposeModal] = useState<{
    dir: string;
    filename: string;
    content: string;
    saving: boolean;
  } | null>(null);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const askConfirm = (
    title: string,
    message: string,
    onConfirm: () => void,
    danger = true
  ) => {
    setConfirmDialog({ title, message, danger, onConfirm });
  };

  const fetchStats = useCallback(async () => {
    if (!sessionId) return;
    try {
      const list = await dockerStats(sessionId);
      const map: Record<string, DockerContainerStat> = {};
      for (const s of list) {
        map[s.id.slice(0, 12)] = s;
      }
      setStatsMap(map);
    } catch {
      // stats 失败不影响容器列表
    }
  }, [sessionId]);

  const loadContainers = useCallback(
    async (withStats = true) => {
      if (!sessionId) return;
      const res = await opsDockerList(sessionId);
      setAvailable(res.available);
      setUnavailableMsg(res.message ?? null);
      setContainers(res.containers);
      setSelectedIds((prev) => {
        const valid = new Set(res.containers.map((c) => c.id));
        const next = new Set<string>();
        prev.forEach((id) => {
          if (valid.has(id)) next.add(id);
        });
        return next;
      });
      if (
        res.available &&
        withStats &&
        res.containers.some((c) => c.state === "running")
      ) {
        fetchStats();
      }
    },
    [sessionId, fetchStats]
  );

  const loadCurrentTab = useCallback(
    async (target: SubTab = subTab) => {
      if (!sessionId) return;
      setLoading(true);
      setError(null);
      try {
        if (target === "containers") {
          await loadContainers(true);
        } else if (target === "images") {
          const [imgs, cRes] = await Promise.all([
            dockerListImages(sessionId),
            opsDockerList(sessionId),
          ]);
          setImages(imgs);
          setContainers(cRes.containers);
        } else if (target === "compose") {
          const res = await dockerListCompose(sessionId);
          setComposeAvailable(res.available);
          setComposeMsg(res.message ?? null);
          setComposeProjects(res.projects);
        } else if (target === "networks") {
          setNetworks(await dockerListNetworks(sessionId));
        } else if (target === "volumes") {
          setVolumes(await dockerListVolumes(sessionId));
        } else if (target === "overview") {
          const [ov, cRes, imgs, nets, vols] = await Promise.all([
            dockerOverview(sessionId),
            opsDockerList(sessionId),
            dockerListImages(sessionId).catch(() => []),
            dockerListNetworks(sessionId).catch(() => []),
            dockerListVolumes(sessionId).catch(() => []),
          ]);
          setOverview(ov);
          setAvailable(cRes.available);
          setUnavailableMsg(cRes.message ?? null);
          setContainers(cRes.containers);
          setImages(imgs);
          setNetworks(nets);
          setVolumes(vols);
        } else if (target === "config") {
          try {
            const text = await sftpReadText(sessionId, DAEMON_JSON_PATH);
            setDaemonConfig(text.trim() ? text : "{\n}\n");
          } catch {
            setDaemonConfig("{\n}\n");
          }
        }
      } catch (err) {
        setError(String(err));
      } finally {
        setLoading(false);
      }
    },
    [sessionId, subTab, loadContainers]
  );

  useEffect(() => {
    if (active && sessionId) {
      loadCurrentTab(subTab);
    }
  }, [active, sessionId, subTab, loadCurrentTab]);

  useEffect(() => {
    if (
      !active ||
      !sessionId ||
      subTab !== "containers" ||
      autoRefreshSec <= 0
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      loadContainers(true).catch(() => {});
    }, autoRefreshSec * 1000);
    return () => window.clearInterval(timer);
  }, [active, sessionId, subTab, autoRefreshSec, loadContainers]);

  useEffect(() => {
    if (!moreMenu) return;
    const close = () => setMoreMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreMenu]);

  const runAction = async (
    label: string,
    fn: () => Promise<unknown>,
    reload: SubTab = subTab
  ) => {
    setBusyMsg(label);
    setError(null);
    try {
      await fn();
      showNotice(`${label}完成`);
      await loadCurrentTab(reload);
    } catch (err) {
      setError(`${label}失败: ${String(err)}`);
    } finally {
      setBusyMsg(null);
    }
  };

  const handleContainerAction = (
    ids: string[],
    action: DockerContainerAction,
    force = false
  ) => {
    if (!sessionId || ids.length === 0) return;
    const actionLabel: Record<DockerContainerAction, string> = {
      start: "启动容器",
      stop: "停止容器",
      restart: "重启容器",
      pause: "暂停容器",
      unpause: "恢复容器",
      kill: "强制停止容器",
      rm: "删除容器",
    };
    const execute = async () => {
      await runAction(
        actionLabel[action],
        () =>
          dockerBatchAction(
            sessionId,
            ids,
            action,
            action === "rm" || force,
            false
          ),
        "containers"
      );
      setSelectedIds(new Set());
    };
    if (action === "rm") {
      askConfirm(
        "删除容器",
        `确认删除选中的 ${ids.length} 个容器吗？运行中的容器将被强制移除。`,
        execute,
        true
      );
    } else {
      execute();
    }
  };

  const openCreateModal = (initialImage = "") => {
    setCreateInitialImage(initialImage);
    setCreateOpen(true);
    if (sessionId && networks.length === 0) {
      dockerListNetworks(sessionId)
        .then(setNetworks)
        .catch(() => {});
    }
  };

  const openComposeYaml = async (proj: DockerComposeProject) => {
    if (!sessionId) return;
    const firstFile = proj.config_files.split(",")[0]?.trim();
    if (!firstFile) {
      setError("未找到该项目的编排文件路径");
      return;
    }
    setBusyMsg("读取编排文件");
    setError(null);
    try {
      const content = await sftpReadText(sessionId, firstFile);
      setYamlModal({
        projectName: proj.name,
        path: firstFile,
        content,
        saving: false,
      });
    } catch (err) {
      setError(`读取 ${firstFile} 失败: ${String(err)}`);
    } finally {
      setBusyMsg(null);
    }
  };

  const saveComposeYaml = async (redeploy: boolean) => {
    if (!sessionId || !yamlModal) return;
    setYamlModal({ ...yamlModal, saving: true });
    setError(null);
    try {
      await sftpWriteText(sessionId, yamlModal.path, yamlModal.content);
      if (redeploy) {
        await dockerComposeAction(sessionId, yamlModal.path, "up");
        showNotice(`已保存并重新部署 ${yamlModal.projectName}`);
      } else {
        showNotice(`已保存 ${yamlModal.path}`);
      }
      setYamlModal(null);
      await loadCurrentTab("compose");
    } catch (err) {
      setError(`保存失败: ${String(err)}`);
      setYamlModal((prev) => (prev ? { ...prev, saving: false } : null));
    }
  };

  const handleCreateCompose = async () => {
    if (!sessionId || !newComposeModal) return;
    const dir = newComposeModal.dir.trim().replace(/\/+$/, "");
    const filename = newComposeModal.filename.trim() || "docker-compose.yml";
    if (!dir) {
      setError("请输入项目目录路径，例如 /opt/docker/myapp");
      return;
    }
    setNewComposeModal({ ...newComposeModal, saving: true });
    setError(null);
    try {
      await dockerEnsureDir(sessionId, dir);
      const fullPath = `${dir}/${filename}`;
      await sftpWriteText(sessionId, fullPath, newComposeModal.content);
      await dockerComposeAction(sessionId, fullPath, "up");
      showNotice(`已创建并启动编排 ${fullPath}`);
      setNewComposeModal(null);
      await loadCurrentTab("compose");
    } catch (err) {
      setError(`创建编排失败: ${String(err)}`);
      setNewComposeModal((prev) => (prev ? { ...prev, saving: false } : null));
    }
  };

  const applyDaemonPreset = (preset: "mirrors" | "logs") => {
    try {
      const obj = JSON.parse(daemonConfig.trim() || "{}");
      if (preset === "mirrors") {
        obj["registry-mirrors"] = [
          "https://docker.1ms.run",
          "https://docker.xuanyuan.me",
        ];
      } else {
        obj["log-driver"] = "json-file";
        obj["log-opts"] = { "max-size": "50m", "max-file": "3" };
      }
      setDaemonConfig(JSON.stringify(obj, null, 2) + "\n");
      setError(null);
    } catch {
      setError("当前 JSON 格式有误，无法自动合并模板，请先修正语法");
    }
  };

  const saveDaemonConfig = async (restart: boolean) => {
    if (!sessionId) return;
    try {
      JSON.parse(daemonConfig.trim() || "{}");
    } catch (err) {
      setError(`daemon.json 语法错误: ${String(err)}`);
      return;
    }
    setDaemonSaving(true);
    setError(null);
    try {
      await dockerEnsureDir(sessionId, "/etc/docker");
      await sftpWriteText(sessionId, DAEMON_JSON_PATH, daemonConfig);
      if (restart) {
        await dockerRestartDaemon(sessionId);
        showNotice("已保存 daemon.json 并重启 Docker 服务");
      } else {
        showNotice("已保存 /etc/docker/daemon.json");
      }
    } catch (err) {
      setError(`保存配置失败: ${String(err)}`);
    } finally {
      setDaemonSaving(false);
    }
  };

  const runningCount = useMemo(
    () => containers.filter((c) => c.state === "running").length,
    [containers]
  );
  const stoppedCount = containers.length - runningCount;

  const filteredContainers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return containers.filter((c) => {
      if (statusFilter === "running" && c.state !== "running") return false;
      if (statusFilter === "stopped" && c.state === "running") return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.image.toLowerCase().includes(q) ||
        c.ports.toLowerCase().includes(q) ||
        c.ip.toLowerCase().includes(q) ||
        c.compose_project.toLowerCase().includes(q)
      );
    });
  }, [containers, query, statusFilter]);

  const usedImages = useMemo(
    () => new Set(containers.map((c) => c.image)),
    [containers]
  );

  const filteredImages = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return images;
    return images.filter(
      (img) =>
        `${img.repository}:${img.tag}`.toLowerCase().includes(q) ||
        img.id.toLowerCase().includes(q)
    );
  }, [images, query]);

  const allFilteredSelected =
    filteredContainers.length > 0 &&
    filteredContainers.every((c) => selectedIds.has(c.id));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredContainers.map((c) => c.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const formatPorts = (portsStr: string) =>
    portsStr
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  if (!sessionId) {
    return (
      <div
        className={
          active
            ? "flex h-full items-center justify-center text-xs text-zinc-500"
            : "hidden"
        }
      >
        宿主机 SSH 会话已断开，重连主机后将自动恢复 Docker 工作台
      </div>
    );
  }

  return (
    <div
      className={
        active
          ? "flex h-full flex-col overflow-hidden bg-zinc-950 text-zinc-100"
          : "hidden"
      }
    >
      {/* 顶部二级导航（对标 1Panel） */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/70 px-3 text-xs">
        <div className="flex items-center gap-1 overflow-x-auto">
          {(
            [
              ["overview", "概览", Info],
              ["containers", "容器", Box],
              ["compose", "编排", FileCode2],
              ["images", "镜像", Layers],
              ["networks", "网络", Network],
              ["volumes", "存储卷", HardDrive],
              ["config", "配置", Settings],
            ] as [SubTab, string, typeof Box][]
          ).map(([key, label, Icon]) => {
            const isAct = subTab === key;
            return (
              <button
                key={key}
                onClick={() => {
                  setSubTab(key);
                  setQuery("");
                }}
                className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${
                  isAct
                    ? "bg-sky-500/15 text-sky-400"
                    : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {busyMsg && (
            <span className="flex items-center gap-1.5 rounded bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              {busyMsg}...
            </span>
          )}
          {notice && (
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-400">
              {notice}
            </span>
          )}
          <span className="font-mono text-[11px] text-zinc-500">
            {tab.host?.host}
          </span>
        </div>
      </div>

      {error && (
        <div className="flex shrink-0 items-center justify-between border-b border-red-500/20 bg-red-500/10 px-4 py-1.5 text-xs text-red-400">
          <span className="truncate">{error}</span>
          <button
            onClick={() => setError(null)}
            className="ml-2 shrink-0 text-zinc-400 hover:text-zinc-200"
          >
            关闭
          </button>
        </div>
      )}

      {!available ? (
        <div className="flex flex-1 items-center justify-center text-sm text-zinc-500">
          {unavailableMsg || "当前服务器未安装或未启动 Docker"}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* ===================== 容器 Tab ===================== */}
          {subTab === "containers" && (
            <>
              <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800/80 px-4 py-2 text-xs">
                {(
                  [
                    ["all", "所有", containers.length],
                    ["running", "已启动", runningCount],
                    ["stopped", "已停止", stoppedCount],
                  ] as [StatusFilter, string, number][]
                ).map(([k, label, count]) => (
                  <button
                    key={k}
                    onClick={() => setStatusFilter(k)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      statusFilter === k
                        ? "bg-sky-600 text-white"
                        : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    }`}
                  >
                    {label} · {count}
                  </button>
                ))}
              </div>

              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => openCreateModal("")}
                    className="flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>创建容器</span>
                  </button>
                  <button
                    onClick={() =>
                      askConfirm(
                        "清理已停止容器",
                        "确认清理所有处于已停止状态的容器吗？此操作不可撤销。",
                        () =>
                          runAction(
                            "清理已停止容器",
                            () => dockerPruneContainers(sessionId),
                            "containers"
                          )
                      )
                    }
                    className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                    <span>清理容器</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex items-center rounded-md border border-zinc-800 bg-zinc-900 p-0.5">
                    <button
                      onClick={() => setViewMode("card")}
                      title="卡片视图"
                      className={`rounded p-1 ${
                        viewMode === "card"
                          ? "bg-sky-600 text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => setViewMode("table")}
                      title="表格视图"
                      className={`rounded p-1 ${
                        viewMode === "table"
                          ? "bg-sky-600 text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <LayoutList className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索容器 / 镜像 / IP / 端口..."
                      className="w-56 rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pl-8 pr-2.5 text-xs text-zinc-200 outline-none focus:border-sky-500"
                    />
                  </div>

                  <select
                    value={autoRefreshSec}
                    onChange={(e) => setAutoRefreshSec(Number(e.target.value))}
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300 outline-none focus:border-sky-500"
                  >
                    <option value={0}>不刷新</option>
                    <option value={5}>每 5 秒</option>
                    <option value={10}>每 10 秒</option>
                    <option value={30}>每 30 秒</option>
                  </select>

                  <button
                    onClick={() => loadCurrentTab("containers")}
                    className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                    />
                    <span>刷新</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-auto">
                {loading && containers.length === 0 ? (
                  <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在加载容器列表...</span>
                  </div>
                ) : filteredContainers.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                    暂无匹配的容器
                  </div>
                ) : viewMode === "table" ? (
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-900/95 text-[11px] text-zinc-400">
                      <tr>
                        <th className="w-9 px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={allFilteredSelected}
                            onChange={toggleSelectAll}
                            className="accent-sky-500"
                          />
                        </th>
                        <th className="px-3 py-2.5 font-medium">名称</th>
                        <th className="px-3 py-2.5 font-medium">镜像</th>
                        <th className="px-3 py-2.5 font-medium">状态</th>
                        <th className="px-3 py-2.5 font-medium">资源使用率</th>
                        <th className="px-3 py-2.5 font-medium">IP 地址</th>
                        <th className="px-3 py-2.5 font-medium">关联编排</th>
                        <th className="px-3 py-2.5 font-medium">端口</th>
                        <th className="w-40 px-3 py-2.5 text-right font-medium">
                          操作
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {filteredContainers.map((c) => {
                        const running = c.state === "running";
                        const paused = c.state === "paused";
                        const stat = statsMap[c.id.slice(0, 12)];
                        const ports = formatPorts(c.ports);
                        return (
                          <tr key={c.id} className="hover:bg-zinc-900/60">
                            <td className="px-3 py-2.5">
                              <input
                                type="checkbox"
                                checked={selectedIds.has(c.id)}
                                onChange={() => toggleSelectOne(c.id)}
                                className="accent-sky-500"
                              />
                            </td>
                            <td className="max-w-[200px] px-3 py-2.5">
                              <button
                                onClick={() =>
                                  setInspectTarget({ id: c.id, name: c.name })
                                }
                                title={`点击查看详情 (${c.id})`}
                                className="block max-w-full truncate text-left font-medium text-sky-400 hover:underline"
                              >
                                {c.name}
                              </button>
                            </td>
                            <td
                              title={c.image}
                              className="max-w-[200px] truncate px-3 py-2.5 font-mono text-[11px] text-zinc-300"
                            >
                              {c.image}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <span
                                title={c.status}
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                  running
                                    ? "bg-emerald-500/15 text-emerald-400"
                                    : paused
                                    ? "bg-amber-500/15 text-amber-400"
                                    : "bg-red-500/15 text-red-400"
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    running
                                      ? "bg-emerald-400"
                                      : paused
                                      ? "bg-amber-400"
                                      : "bg-red-400"
                                  }`}
                                />
                                {running
                                  ? "已启动"
                                  : paused
                                  ? "已暂停"
                                  : "已停止"}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-zinc-400">
                              {running && stat ? (
                                <div className="leading-tight">
                                  <div>
                                    CPU:{" "}
                                    <span className="text-zinc-200">
                                      {stat.cpu_perc}
                                    </span>
                                  </div>
                                  <div title={stat.mem_usage}>
                                    内存:{" "}
                                    <span className="text-zinc-200">
                                      {stat.mem_perc}
                                    </span>
                                  </div>
                                </div>
                              ) : (
                                <span className="text-zinc-600">—</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-zinc-300">
                              {c.ip || <span className="text-zinc-600">—</span>}
                            </td>
                            <td className="max-w-[130px] truncate px-3 py-2.5 text-[11px] text-zinc-400">
                              {c.compose_project ? (
                                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-zinc-300">
                                  {c.compose_project}
                                </span>
                              ) : (
                                <span className="text-zinc-600">—</span>
                              )}
                            </td>
                            <td className="max-w-[220px] px-3 py-2.5">
                              {ports.length === 0 ? (
                                <span className="text-zinc-600">—</span>
                              ) : (
                                <div className="flex flex-wrap gap-1">
                                  {ports.slice(0, 3).map((p, idx) => (
                                    <span
                                      key={idx}
                                      title={p}
                                      className="max-w-[200px] truncate rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300"
                                    >
                                      {p}
                                    </span>
                                  ))}
                                  {ports.length > 3 && (
                                    <span
                                      title={ports.join("\n")}
                                      className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400"
                                    >
                                      +{ports.length - 3}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  disabled={!running || !onEnterContainer}
                                  onClick={() =>
                                    onEnterContainer?.(c.id, c.name)
                                  }
                                  className="rounded px-1.5 py-1 text-sky-400 hover:bg-sky-500/15 disabled:opacity-30"
                                >
                                  终端
                                </button>
                                <button
                                  onClick={() =>
                                    setLogTarget({
                                      target: c.id,
                                      title: `Docker 日志 · ${c.name}`,
                                    })
                                  }
                                  className="rounded px-1.5 py-1 text-zinc-300 hover:bg-zinc-800"
                                >
                                  日志
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const rect =
                                      e.currentTarget.getBoundingClientRect();
                                    setMoreMenu(
                                      moreMenu?.container.id === c.id
                                        ? null
                                        : {
                                            container: c,
                                            x: Math.min(
                                              rect.right - 150,
                                              window.innerWidth - 165
                                            ),
                                            y: Math.min(
                                              rect.bottom + 4,
                                              window.innerHeight - 280
                                            ),
                                          }
                                    );
                                  }}
                                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-zinc-300 hover:bg-zinc-800"
                                >
                                  <span>更多</span>
                                  <ChevronDown className="h-3 w-3" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 p-4 md:grid-cols-2 xl:grid-cols-3">
                    {filteredContainers.map((c) => {
                      const running = c.state === "running";
                      const stat = statsMap[c.id.slice(0, 12)];
                      return (
                        <div
                          key={c.id}
                          className="flex flex-col justify-between rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 hover:border-zinc-700"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <button
                                onClick={() =>
                                  setInspectTarget({ id: c.id, name: c.name })
                                }
                                className="flex min-w-0 items-center gap-1.5 text-left"
                              >
                                <span
                                  className={`h-2 w-2 shrink-0 rounded-full ${
                                    running ? "bg-emerald-400" : "bg-red-400"
                                  }`}
                                />
                                <span className="truncate text-xs font-semibold text-sky-400 hover:underline">
                                  {c.name}
                                </span>
                              </button>
                              <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                                {c.status}
                              </span>
                            </div>
                            <div className="truncate font-mono text-[11px] text-zinc-400">
                              {c.image}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-500">
                              {c.ip && <span>IP: {c.ip}</span>}
                              {running && stat && (
                                <span>
                                  CPU {stat.cpu_perc} · MEM {stat.mem_perc}
                                </span>
                              )}
                            </div>
                            {c.ports && (
                              <div
                                title={c.ports}
                                className="truncate font-mono text-[10px] text-zinc-500"
                              >
                                {c.ports}
                              </div>
                            )}
                          </div>

                          <div className="mt-3 flex items-center gap-1 border-t border-zinc-800 pt-2 text-[11px]">
                            <button
                              disabled={!running || !onEnterContainer}
                              onClick={() => onEnterContainer?.(c.id, c.name)}
                              className="flex items-center gap-1 rounded bg-sky-500/15 px-2 py-1 text-sky-400 hover:bg-sky-500/25 disabled:opacity-35"
                            >
                              <TerminalIcon className="h-3 w-3" />
                              <span>终端</span>
                            </button>
                            <button
                              onClick={() =>
                                setLogTarget({
                                  target: c.id,
                                  title: `Docker 日志 · ${c.name}`,
                                })
                              }
                              className="flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
                            >
                              <ScrollText className="h-3 w-3" />
                              <span>日志</span>
                            </button>
                            <button
                              onClick={() =>
                                handleContainerAction([c.id], "restart")
                              }
                              className="flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
                            >
                              <RotateCw className="h-3 w-3" />
                              <span>重启</span>
                            </button>
                            <button
                              onClick={() =>
                                handleContainerAction(
                                  [c.id],
                                  running ? "stop" : "start"
                                )
                              }
                              className={`ml-auto flex items-center gap-1 rounded px-2 py-1 ${
                                running
                                  ? "bg-red-500/15 text-red-400 hover:bg-red-500/25"
                                  : "bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25"
                              }`}
                            >
                              {running ? "停止" : "启动"}
                            </button>
                            <button
                              onClick={() =>
                                handleContainerAction([c.id], "rm", true)
                              }
                              title="删除容器"
                              className="rounded p-1 text-zinc-500 hover:bg-red-500/15 hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center justify-between border-t border-zinc-800 bg-zinc-900/80 px-4 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-zinc-400">
                    已选{" "}
                    <strong className="text-zinc-100">
                      {selectedIds.size}
                    </strong>{" "}
                    项
                  </span>
                  {selectedIds.size > 0 && (
                    <>
                      <button
                        onClick={() =>
                          handleContainerAction(Array.from(selectedIds), "start")
                        }
                        className="rounded bg-emerald-500/15 px-2.5 py-1 text-emerald-400 hover:bg-emerald-500/25"
                      >
                        批量启动
                      </button>
                      <button
                        onClick={() =>
                          handleContainerAction(Array.from(selectedIds), "stop")
                        }
                        className="rounded bg-amber-500/15 px-2.5 py-1 text-amber-400 hover:bg-amber-500/25"
                      >
                        批量停止
                      </button>
                      <button
                        onClick={() =>
                          handleContainerAction(
                            Array.from(selectedIds),
                            "restart"
                          )
                        }
                        className="rounded bg-zinc-800 px-2.5 py-1 text-zinc-200 hover:bg-zinc-700"
                      >
                        批量重启
                      </button>
                      <button
                        onClick={() =>
                          handleContainerAction(
                            Array.from(selectedIds),
                            "rm",
                            true
                          )
                        }
                        className="rounded bg-red-500/15 px-2.5 py-1 text-red-400 hover:bg-red-500/25"
                      >
                        批量删除
                      </button>
                    </>
                  )}
                </div>
                <div className="text-zinc-500">
                  共 {filteredContainers.length} 个容器
                </div>
              </div>
            </>
          )}

          {/* ===================== 编排 (Compose) Tab ===================== */}
          {subTab === "compose" && (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/80 px-4 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() =>
                      setNewComposeModal({
                        dir: "/opt/docker/my-app",
                        filename: "docker-compose.yml",
                        content: DEFAULT_COMPOSE_TEMPLATE,
                        saving: false,
                      })
                    }
                    className="flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>新建编排</span>
                  </button>
                  <span className="text-zinc-400">
                    支持在线编辑 YAML 并一键重新部署
                  </span>
                </div>
                <button
                  onClick={() => loadCurrentTab("compose")}
                  className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                  />
                  <span>刷新</span>
                </button>
              </div>
              <div className="flex-1 overflow-auto">
                {!composeAvailable ? (
                  <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                    {composeMsg || "未检测到 docker compose 插件"}
                  </div>
                ) : composeProjects.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                    暂无 Docker Compose 编排项目，点击左上角「新建编排」快速创建
                  </div>
                ) : (
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 border-b border-zinc-800 bg-zinc-900/95 text-[11px] text-zinc-400">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">项目名</th>
                        <th className="px-4 py-2.5 font-medium">状态</th>
                        <th className="px-4 py-2.5 font-medium">配置文件</th>
                        <th className="px-4 py-2.5 text-right font-medium">
                          操作
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {composeProjects.map((p) => {
                        const firstCfg =
                          p.config_files.split(",")[0]?.trim() ?? "";
                        const act = (
                          action: DockerComposeAction,
                          label: string
                        ) =>
                          runAction(
                            `${label} ${p.name}`,
                            () =>
                              dockerComposeAction(sessionId, firstCfg, action),
                            "compose"
                          );
                        return (
                          <tr key={p.name} className="hover:bg-zinc-900/60">
                            <td className="px-4 py-2.5 font-semibold text-zinc-100">
                              {p.name}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[11px] text-emerald-400">
                              {p.status}
                            </td>
                            <td
                              title={p.config_files}
                              className="max-w-md truncate px-4 py-2.5 font-mono text-[11px] text-zinc-400"
                            >
                              {p.config_files || "-"}
                            </td>
                            <td className="whitespace-nowrap px-4 py-2.5 text-right">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  disabled={!firstCfg}
                                  onClick={() => openComposeYaml(p)}
                                  className="rounded px-2 py-1 text-sky-400 hover:bg-sky-500/15 disabled:opacity-35"
                                >
                                  编辑 YAML
                                </button>
                                <button
                                  disabled={!firstCfg}
                                  onClick={() => act("up", "启动编排")}
                                  className="rounded px-2 py-1 text-emerald-400 hover:bg-emerald-500/15 disabled:opacity-35"
                                >
                                  启动
                                </button>
                                <button
                                  disabled={!firstCfg}
                                  onClick={() => act("restart", "重启编排")}
                                  className="rounded px-2 py-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35"
                                >
                                  重启
                                </button>
                                <button
                                  disabled={!firstCfg}
                                  onClick={() => act("pull", "拉取镜像")}
                                  className="rounded px-2 py-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35"
                                >
                                  拉取
                                </button>
                                <button
                                  disabled={!firstCfg}
                                  onClick={() =>
                                    askConfirm(
                                      "停止编排项目",
                                      `确认执行 docker compose down 停止并移除 ${p.name} 的容器吗？`,
                                      () => act("down", "停止编排")
                                    )
                                  }
                                  className="rounded px-2 py-1 text-red-400 hover:bg-red-500/15 disabled:opacity-35"
                                >
                                  停止
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* ===================== 镜像 Tab ===================== */}
          {subTab === "images" && (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <input
                    value={pullImageName}
                    onChange={(e) => setPullImageName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && pullImageName.trim()) {
                        const target = pullImageName.trim();
                        setPullImageName("");
                        runAction(
                          `拉取镜像 ${target}`,
                          () => dockerPullImage(sessionId, target),
                          "images"
                        );
                      }
                    }}
                    placeholder="输入镜像名拉取，如 nginx:alpine"
                    className="w-64 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-sky-500"
                  />
                  <button
                    disabled={!pullImageName.trim()}
                    onClick={() => {
                      const target = pullImageName.trim();
                      setPullImageName("");
                      runAction(
                        `拉取镜像 ${target}`,
                        () => dockerPullImage(sessionId, target),
                        "images"
                      );
                    }}
                    className="flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>拉取镜像</span>
                  </button>
                  <button
                    onClick={() =>
                      askConfirm(
                        "清理未使用镜像",
                        "确认清理所有悬空/未使用的镜像吗？",
                        () =>
                          runAction(
                            "清理未使用镜像",
                            () => dockerPruneImages(sessionId),
                            "images"
                          )
                      )
                    }
                    className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
                    <span>清理镜像</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索镜像 / ID..."
                      className="w-48 rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pl-8 pr-2 text-xs text-zinc-200 outline-none focus:border-sky-500"
                    />
                  </div>
                  <button
                    onClick={() => loadCurrentTab("images")}
                    className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                    />
                    <span>刷新</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 border-b border-zinc-800 bg-zinc-900/95 text-[11px] text-zinc-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">镜像名称</th>
                      <th className="px-4 py-2.5 font-medium">ID</th>
                      <th className="px-4 py-2.5 font-medium">状态</th>
                      <th className="px-4 py-2.5 font-medium">大小</th>
                      <th className="px-4 py-2.5 font-medium">创建时间</th>
                      <th className="px-4 py-2.5 text-right font-medium">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {filteredImages.map((img, i) => {
                      const hasTag =
                        img.repository !== "<none>" && img.tag !== "<none>";
                      const fullName = hasTag
                        ? `${img.repository}:${img.tag}`
                        : img.id;
                      const inUse =
                        usedImages.has(fullName) ||
                        (img.tag === "latest" &&
                          usedImages.has(img.repository));
                      return (
                        <tr
                          key={`${img.id}-${img.tag}-${i}`}
                          className="hover:bg-zinc-900/60"
                        >
                          <td className="px-4 py-2.5 font-mono text-zinc-100">
                            {img.repository}
                            <span className="ml-1.5 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-sky-400">
                              {img.tag}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-400">
                            {img.id.slice(0, 12)}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] ${
                                inUse
                                  ? "bg-emerald-500/15 text-emerald-400"
                                  : "bg-zinc-800 text-zinc-400"
                              }`}
                            >
                              {inUse ? "使用中" : "未使用"}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-300">
                            {img.size}
                          </td>
                          <td className="px-4 py-2.5 text-[11px] text-zinc-400">
                            {img.created_since}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              {hasTag && (
                                <button
                                  onClick={() => openCreateModal(fullName)}
                                  className="rounded px-2 py-1 text-sky-400 hover:bg-sky-500/15"
                                >
                                  创建容器
                                </button>
                              )}
                              <button
                                onClick={() =>
                                  askConfirm(
                                    "删除镜像",
                                    `确认删除镜像 ${fullName} 吗？`,
                                    () =>
                                      runAction(
                                        `删除镜像 ${fullName}`,
                                        () =>
                                          dockerRemoveImage(
                                            sessionId,
                                            fullName,
                                            false
                                          ),
                                        "images"
                                      )
                                  )
                                }
                                className="rounded px-2 py-1 text-red-400 hover:bg-red-500/15"
                              >
                                删除
                              </button>
                              <button
                                onClick={() =>
                                  askConfirm(
                                    "强制删除镜像",
                                    `确认强制删除镜像 ${fullName} (docker rmi -f) 吗？`,
                                    () =>
                                      runAction(
                                        `强制删除镜像 ${fullName}`,
                                        () =>
                                          dockerRemoveImage(
                                            sessionId,
                                            fullName,
                                            true
                                          ),
                                        "images"
                                      )
                                  )
                                }
                                title="使用 -f 强制删除"
                                className="rounded px-2 py-1 text-amber-400 hover:bg-amber-500/15"
                              >
                                强删
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================== 网络 Tab ===================== */}
          {subTab === "networks" && (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <input
                    value={newNetName}
                    onChange={(e) => setNewNetName(e.target.value)}
                    placeholder="新建网络名称"
                    className="w-48 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-sky-500"
                  />
                  <select
                    value={newNetDriver}
                    onChange={(e) => setNewNetDriver(e.target.value)}
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300 outline-none"
                  >
                    <option value="bridge">bridge</option>
                    <option value="overlay">overlay</option>
                    <option value="macvlan">macvlan</option>
                  </select>
                  <button
                    disabled={!newNetName.trim()}
                    onClick={() => {
                      const n = newNetName.trim();
                      setNewNetName("");
                      runAction(
                        `创建网络 ${n}`,
                        () => dockerCreateNetwork(sessionId, n, newNetDriver),
                        "networks"
                      );
                    }}
                    className="flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>创建网络</span>
                  </button>
                  <button
                    onClick={() =>
                      askConfirm(
                        "清理未使用网络",
                        "确认清理所有未使用的自定义网络吗？",
                        () =>
                          runAction(
                            "清理未使用网络",
                            () => dockerPruneNetworks(sessionId),
                            "networks"
                          )
                      )
                    }
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                  >
                    清理网络
                  </button>
                </div>
                <button
                  onClick={() => loadCurrentTab("networks")}
                  className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                  />
                  <span>刷新</span>
                </button>
              </div>
              <div className="flex-1 overflow-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 border-b border-zinc-800 bg-zinc-900/95 text-[11px] text-zinc-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">网络名称</th>
                      <th className="px-4 py-2.5 font-medium">驱动</th>
                      <th className="px-4 py-2.5 font-medium">范围</th>
                      <th className="px-4 py-2.5 font-medium">ID</th>
                      <th className="px-4 py-2.5 text-right font-medium">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {networks.map((n) => {
                      const builtin = ["bridge", "host", "none"].includes(
                        n.name
                      );
                      return (
                        <tr key={n.id} className="hover:bg-zinc-900/60">
                          <td className="px-4 py-2.5 font-medium text-zinc-100">
                            {n.name}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-300">
                            {n.driver}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-400">
                            {n.scope}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-500">
                            {n.id.slice(0, 12)}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <button
                              disabled={builtin}
                              onClick={() =>
                                askConfirm(
                                  "删除网络",
                                  `确认删除网络 ${n.name} 吗？`,
                                  () =>
                                    runAction(
                                      `删除网络 ${n.name}`,
                                      () =>
                                        dockerRemoveNetwork(sessionId, n.id),
                                      "networks"
                                    )
                                )
                              }
                              className="rounded px-2 py-1 text-red-400 hover:bg-red-500/15 disabled:opacity-30"
                            >
                              删除
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================== 存储卷 Tab ===================== */}
          {subTab === "volumes" && (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <input
                    value={newVolName}
                    onChange={(e) => setNewVolName(e.target.value)}
                    placeholder="新建存储卷名称"
                    className="w-56 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-sky-500"
                  />
                  <button
                    disabled={!newVolName.trim()}
                    onClick={() => {
                      const v = newVolName.trim();
                      setNewVolName("");
                      runAction(
                        `创建存储卷 ${v}`,
                        () => dockerCreateVolume(sessionId, v),
                        "volumes"
                      );
                    }}
                    className="flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>创建存储卷</span>
                  </button>
                  <button
                    onClick={() =>
                      askConfirm(
                        "清理未使用存储卷",
                        "确认清理所有未挂载的存储卷吗？数据将被永久删除。",
                        () =>
                          runAction(
                            "清理未使用存储卷",
                            () => dockerPruneVolumes(sessionId),
                            "volumes"
                          )
                      )
                    }
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                  >
                    清理存储卷
                  </button>
                </div>
                <button
                  onClick={() => loadCurrentTab("volumes")}
                  className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                  />
                  <span>刷新</span>
                </button>
              </div>
              <div className="flex-1 overflow-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 border-b border-zinc-800 bg-zinc-900/95 text-[11px] text-zinc-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">存储卷名称</th>
                      <th className="px-4 py-2.5 font-medium">驱动</th>
                      <th className="px-4 py-2.5 font-medium">宿主机挂载点</th>
                      <th className="px-4 py-2.5 text-right font-medium">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {volumes.map((v) => (
                      <tr key={v.name} className="hover:bg-zinc-900/60">
                        <td className="max-w-xs truncate px-4 py-2.5 font-mono text-zinc-100">
                          {v.name}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-300">
                          {v.driver}
                        </td>
                        <td
                          title={v.mountpoint}
                          className="max-w-md truncate px-4 py-2.5 font-mono text-[11px] text-zinc-400"
                        >
                          {v.mountpoint || "-"}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1">
                            {onOpenSftp && v.mountpoint && (
                              <button
                                onClick={() => onOpenSftp(v.mountpoint)}
                                className="inline-flex items-center gap-1 rounded px-2 py-1 text-sky-400 hover:bg-sky-500/15"
                              >
                                <FolderOpen className="h-3 w-3" />
                                <span>SFTP 打开</span>
                              </button>
                            )}
                            <button
                              onClick={() =>
                                askConfirm(
                                  "删除存储卷",
                                  `确认删除存储卷 ${v.name} 吗？`,
                                  () =>
                                    runAction(
                                      `删除存储卷 ${v.name}`,
                                      () =>
                                        dockerRemoveVolume(sessionId, v.name),
                                      "volumes"
                                    )
                                )
                              }
                              className="rounded px-2 py-1 text-red-400 hover:bg-red-500/15"
                            >
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================== 配置 (/etc/docker/daemon.json) Tab ===================== */}
          {subTab === "config" && (
            <div className="flex flex-1 flex-col overflow-hidden p-4 text-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-zinc-200">
                    Docker 守护进程配置（{DAEMON_JSON_PATH}）
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-500">
                    可配置镜像加速源（registry-mirrors）、日志大小限制等，保存后重启 Docker 生效
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => applyDaemonPreset("mirrors")}
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-sky-400 hover:bg-zinc-800"
                  >
                    + 插入镜像加速模板
                  </button>
                  <button
                    onClick={() => applyDaemonPreset("logs")}
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                  >
                    + 插入日志切割限制
                  </button>
                  <button
                    onClick={() => loadCurrentTab("config")}
                    className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                    />
                    <span>重新读取</span>
                  </button>
                </div>
              </div>

              <textarea
                value={daemonConfig}
                onChange={(e) => setDaemonConfig(e.target.value)}
                spellCheck={false}
                className="flex-1 resize-none rounded-lg border border-zinc-800 bg-zinc-900/70 p-4 font-mono text-xs leading-relaxed text-zinc-100 outline-none focus:border-sky-500"
              />

              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  disabled={daemonSaving}
                  onClick={() => saveDaemonConfig(false)}
                  className="rounded-md border border-zinc-700 bg-zinc-800 px-3.5 py-1.5 text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                >
                  仅保存
                </button>
                <button
                  disabled={daemonSaving}
                  onClick={() =>
                    askConfirm(
                      "保存并重启 Docker",
                      "重启 Docker 服务会导致未配置 live-restore 的运行中容器短暂中断，确认继续吗？",
                      () => saveDaemonConfig(true),
                      false
                    )
                  }
                  className="flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {daemonSaving && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>保存并重启 Docker</span>
                </button>
              </div>
            </div>
          )}

          {/* ===================== 概览 Tab ===================== */}
          {subTab === "overview" && (
            <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                <StatCard
                  label="Docker 版本"
                  value={overview?.version || "-"}
                  accent="text-sky-400"
                />
                <StatCard
                  label="运行中容器"
                  value={`${runningCount} / ${containers.length}`}
                  accent="text-emerald-400"
                />
                <StatCard
                  label="本地镜像"
                  value={String(images.length)}
                  accent="text-zinc-100"
                />
                <StatCard
                  label="网络数量"
                  value={String(networks.length)}
                  accent="text-zinc-100"
                />
                <StatCard
                  label="存储卷数量"
                  value={String(volumes.length)}
                  accent="text-zinc-100"
                />
              </div>

              <div className="rounded-lg border border-zinc-800 bg-zinc-900/50">
                <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
                  <span className="font-semibold text-zinc-200">
                    磁盘空间占用 (docker system df)
                  </span>
                  <button
                    onClick={() => loadCurrentTab("overview")}
                    className="flex items-center gap-1 rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                    />
                    <span>刷新</span>
                  </button>
                </div>
                <table className="w-full border-collapse text-left">
                  <thead className="border-b border-zinc-800/80 text-[11px] text-zinc-400">
                    <tr>
                      <th className="px-4 py-2 font-medium">类型</th>
                      <th className="px-4 py-2 font-medium">总数</th>
                      <th className="px-4 py-2 font-medium">活跃</th>
                      <th className="px-4 py-2 font-medium">占用空间</th>
                      <th className="px-4 py-2 font-medium">可回收空间</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60 font-mono text-[11px]">
                    {(overview?.df ?? []).map((item) => (
                      <tr key={item.kind}>
                        <td className="px-4 py-2 font-sans text-zinc-200">
                          {item.kind}
                        </td>
                        <td className="px-4 py-2 text-zinc-300">
                          {item.total_count}
                        </td>
                        <td className="px-4 py-2 text-zinc-300">
                          {item.active}
                        </td>
                        <td className="px-4 py-2 text-zinc-200">{item.size}</td>
                        <td className="px-4 py-2 text-amber-400">
                          {item.reclaimable}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 固定定位“更多”菜单（避免被表格 overflow 裁切） */}
      {moreMenu &&
        (() => {
          const c = moreMenu.container;
          const running = c.state === "running";
          const paused = c.state === "paused";
          return (
            <div
              style={{ left: moreMenu.x, top: moreMenu.y }}
              onClick={(e) => e.stopPropagation()}
              className="fixed z-50 w-40 rounded-lg border border-zinc-700 bg-zinc-900 py-1 text-left text-xs shadow-2xl"
            >
              {!running && !paused && (
                <MenuBtn
                  icon={Play}
                  label="启动"
                  onClick={() => {
                    setMoreMenu(null);
                    handleContainerAction([c.id], "start");
                  }}
                />
              )}
              {running && (
                <MenuBtn
                  icon={Square}
                  label="停止"
                  onClick={() => {
                    setMoreMenu(null);
                    handleContainerAction([c.id], "stop");
                  }}
                />
              )}
              <MenuBtn
                icon={RotateCw}
                label="重启"
                onClick={() => {
                  setMoreMenu(null);
                  handleContainerAction([c.id], "restart");
                }}
              />
              {running && (
                <MenuBtn
                  icon={Pause}
                  label="暂停"
                  onClick={() => {
                    setMoreMenu(null);
                    handleContainerAction([c.id], "pause");
                  }}
                />
              )}
              {paused && (
                <MenuBtn
                  icon={Play}
                  label="恢复"
                  onClick={() => {
                    setMoreMenu(null);
                    handleContainerAction([c.id], "unpause");
                  }}
                />
              )}
              {running && (
                <MenuBtn
                  icon={Zap}
                  label="强制停止"
                  onClick={() => {
                    setMoreMenu(null);
                    handleContainerAction([c.id], "kill");
                  }}
                />
              )}
              <div className="my-1 border-t border-zinc-800" />
              <MenuBtn
                icon={Pencil}
                label="重命名"
                onClick={() => {
                  setMoreMenu(null);
                  setRenameDialog({ id: c.id, oldName: c.name, value: c.name });
                }}
              />
              <MenuBtn
                icon={Info}
                label="详情 Inspect"
                onClick={() => {
                  setMoreMenu(null);
                  setInspectTarget({ id: c.id, name: c.name });
                }}
              />
              <MenuBtn
                icon={Trash2}
                label="删除容器"
                danger
                onClick={() => {
                  setMoreMenu(null);
                  handleContainerAction([c.id], "rm", true);
                }}
              />
            </div>
          );
        })()}

      {/* 弹窗们 */}
      {logTarget && (
        <LogViewerModal
          sessionId={sessionId}
          kind="docker"
          target={logTarget.target}
          title={logTarget.title}
          onClose={() => setLogTarget(null)}
        />
      )}

      {inspectTarget && (
        <DockerInspectModal
          sessionId={sessionId}
          containerId={inspectTarget.id}
          containerName={inspectTarget.name}
          onOpenSftp={onOpenSftp}
          onClose={() => setInspectTarget(null)}
        />
      )}

      {createOpen && (
        <DockerCreateModal
          sessionId={sessionId}
          initialImage={createInitialImage}
          networks={networks}
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            showNotice("容器创建成功");
            setSubTab("containers");
            loadCurrentTab("containers");
          }}
        />
      )}

      {/* 重命名容器弹窗 */}
      {renameDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const nextName = renameDialog.value.trim();
              if (!nextName || nextName === renameDialog.oldName) {
                setRenameDialog(null);
                return;
              }
              const { id } = renameDialog;
              setRenameDialog(null);
              runAction(
                `重命名容器为 ${nextName}`,
                () => dockerRename(sessionId, id, nextName),
                "containers"
              );
            }}
            className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-xs shadow-2xl"
          >
            <h3 className="mb-3 text-sm font-semibold text-zinc-100">
              重命名容器
            </h3>
            <input
              autoFocus
              value={renameDialog.value}
              onChange={(e) =>
                setRenameDialog({ ...renameDialog, value: e.target.value })
              }
              className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 outline-none focus:border-sky-500"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameDialog(null)}
                className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                确认
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 通用确认弹窗（替代 window.confirm，兼容 macOS WKWebView） */}
      {confirmDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-xs shadow-2xl">
            <h3 className="text-sm font-semibold text-zinc-100">
              {confirmDialog.title}
            </h3>
            <p className="mt-2 leading-relaxed text-zinc-400">
              {confirmDialog.message}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setConfirmDialog(null)}
                className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                取消
              </button>
              <button
                onClick={() => {
                  const fn = confirmDialog.onConfirm;
                  setConfirmDialog(null);
                  fn();
                }}
                className={`rounded-md px-3.5 py-1.5 font-medium text-white ${
                  confirmDialog.danger
                    ? "bg-red-600 hover:bg-red-500"
                    : "bg-sky-600 hover:bg-sky-500"
                }`}
              >
                确认
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑已有 Compose YAML 弹窗 */}
      {yamlModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="flex h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-zinc-100">
                  编辑编排文件 · {yamlModal.projectName}
                </h3>
                <p className="truncate font-mono text-[11px] text-zinc-500">
                  {yamlModal.path}
                </p>
              </div>
              <button
                onClick={() => setYamlModal(null)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              value={yamlModal.content}
              onChange={(e) =>
                setYamlModal({ ...yamlModal, content: e.target.value })
              }
              spellCheck={false}
              className="flex-1 resize-none bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200 outline-none"
            />
            <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-4 py-3 text-xs">
              <button
                onClick={() => setYamlModal(null)}
                className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                取消
              </button>
              <button
                disabled={yamlModal.saving}
                onClick={() => saveComposeYaml(false)}
                className="rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
              >
                仅保存
              </button>
              <button
                disabled={yamlModal.saving}
                onClick={() => saveComposeYaml(true)}
                className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {yamlModal.saving && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>保存并重新部署</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 新建 Compose 编排弹窗 */}
      {newComposeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="flex h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
              <h3 className="text-sm font-semibold text-zinc-100">
                新建 Docker Compose 编排
              </h3>
              <button
                onClick={() => setNewComposeModal(null)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-[1fr_200px] gap-3 border-b border-zinc-800 p-4 text-xs">
              <div>
                <label className="mb-1 block text-zinc-400">
                  远端项目目录（自动创建）
                </label>
                <input
                  value={newComposeModal.dir}
                  onChange={(e) =>
                    setNewComposeModal({
                      ...newComposeModal,
                      dir: e.target.value,
                    })
                  }
                  placeholder="/opt/docker/my-app"
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-zinc-400">文件名</label>
                <input
                  value={newComposeModal.filename}
                  onChange={(e) =>
                    setNewComposeModal({
                      ...newComposeModal,
                      filename: e.target.value,
                    })
                  }
                  className="w-full rounded border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 outline-none focus:border-sky-500"
                />
              </div>
            </div>
            <textarea
              value={newComposeModal.content}
              onChange={(e) =>
                setNewComposeModal({
                  ...newComposeModal,
                  content: e.target.value,
                })
              }
              spellCheck={false}
              className="flex-1 resize-none bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200 outline-none"
            />
            <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-4 py-3 text-xs">
              <button
                onClick={() => setNewComposeModal(null)}
                className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                取消
              </button>
              <button
                disabled={newComposeModal.saving}
                onClick={handleCreateCompose}
                className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {newComposeModal.saving && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>创建并启动 (up -d)</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuBtn({
  icon: Icon,
  label,
  danger,
  onClick,
}: {
  icon: typeof MoreHorizontal;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${
        danger
          ? "text-red-400 hover:bg-red-600 hover:text-white"
          : "text-zinc-200 hover:bg-sky-600 hover:text-white"
      }`}
    >
      <Icon className="h-3.5 w-3.5" />
      <span>{label}</span>
    </button>
  );
}

function StatCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent: string;
}) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="text-[11px] text-zinc-500">{label}</div>
      <div className={`mt-1 font-mono text-base font-semibold ${accent}`}>
        {value}
      </div>
    </div>
  );
}
