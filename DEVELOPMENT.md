# RustShell 开发文档（AI 运维工作台速览）

> 用 **Rust + Tauri 2.x + React + xterm.js** 打造的下一代 **AI 运维工作台**：结合 **抗量子 SSH 传输（ML-KEM-768）**、**本地全量加密 Vault**、**4 工具低 Token 内置 MCP Server**、**增强零 Agent 实时监控** 与 **右侧实时 AI 操作动态流**，让 AI 安全、低耗、可视化地接管服务器日常运维与项目部署。

---

## 1. 产品定位与核心设计原则

- **定位**：**AI 运维工作台**（而非传统大而全的纯人工 SSH/DB 客户端）。已主动精简前端人工 Docker/Systemd/Crontab/数据库表单工作区，将界面聚焦于 **多标签 SSH 终端 + 左侧增强监控 + 底部 SFTP 文件管理 + 右侧 AI 操作动态流**；底层 Docker/Systemd/Crontab/SFTP/隧道能力统一沉淀给内置 MCP 供 AI 高效调用。
- **商业模式**：**桌面端全部本地能力永久免费、免登录离线可用**；未来仅高级云服务（多设备端到端加密云同步、海外加速节点）通过登录账号校验订阅权益。
- **技术栈**：
  - **桌面框架**：Tauri 2.x（`tauri-plugin-dialog` / `tauri-plugin-updater` / `tauri-plugin-process`）
  - **Rust 后端**：Cargo Workspace，`tokio` 异步运行时
    - SSH / SFTP：`russh` 0.66（`ring` 后端，启用 `kex-mlkem` / `kex-mlkem-nistp` / `kex-sntrup` / `key-mldsa` 抗量子混合密钥交换，自动向下兼容经典算法）+ `russh-sftp` 2.4 + `tar` + `flate2`
    - 内置 MCP Server：`axum` 0.8（Streamable HTTP `127.0.0.1:<port>/mcp`，Bearer Token 鉴权，6 项实时细粒度权限 + Tauri `mcp-updated` 实时推送）
    - 存储与加密：`rusqlite`（`bundled`）+ `argon2` + `aes-gcm` + `hmac-sha256`
    - 会话注册表：`dashmap`
  - **Web 前端**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand + `@xterm/xterm`（WebGL 自动降级）+ `lucide-react`
- **核心架构原则**：
  1. **核心与 UI 彻底解耦**：业务逻辑全部下沉到 `crates/*`，`apps/desktop/src-tauri` 仅作薄胶水层。
  2. **单连接多路复用 + 断线自愈**：每个 `SshSessionHandle` 持有一个 `russh::client::Handle`，终端 PTY、SFTP（`OnceCell` 懒加载复用）、监控采集、打包传输、本地端口转发隧道与 MCP 命令全部复用同一条 SSH 连接；MCP 自动检测并剔除僵尸连接后静默重连。
  3. **传输层抽象**：`crates/transport` 抽象统一 `AsyncStream`，便于后续无缝接入代理/跳板机、QUIC 或 KCP+FEC 海外加速。
  4. **同步字段预留**：SQLite 所有业务表统一使用 UUID 主键 + `updated_at` + `deleted_at`（软删除墓碑），便于后续实现多设备增量同步。

---

## 2. 目录结构

```text
.
├── Cargo.toml                           # Workspace 根配置与共享依赖
├── DEVELOPMENT.md                       # 本文档
├── crates/
│   ├── core/                            # 数据模型（含加密主机档案 notes）、SQLite、信封加密 Vault
│   │   └── src/{lib,model,crypto,db}.rs
│   ├── license/                         # Ed25519 授权与远程策略校验引擎（含签发 CLI）
│   │   └── src/{lib.rs,bin/license_keygen.rs}
│   ├── transport/                       # 传输层抽象（直连 TCP_NODELAY；预留代理/QUIC/KCP）
│   │   └── src/lib.rs
│   ├── ssh/                             # 抗量子 SSH 会话池、PTY、SFTP、过滤打包传输、增强监控、Docker/Systemd/Cron、本地隧道
│   │   └── src/{lib,manager,sftp,monitor,ops,docker}.rs
│   └── mcp/                             # 内置 Streamable HTTP MCP v2（4 大低 Token 核心工具 + 实时动态流 + 后台长任务 + 隧道管理）
│       └── src/lib.rs
└── apps/desktop/                        # Tauri 2.x 桌面应用
    ├── package.json
    ├── pnpm-workspace.yaml              # pnpm 12 允许 esbuild 构建脚本
    ├── src-tauri/
    │   ├── tauri.conf.json
    │   ├── capabilities/default.json
    │   ├── icons/icon.png
    │   └── src/{main,lib}.rs            # Tauri Commands + 二进制 Channel + mcp-updated 事件推送
    └── src/
        ├── api/tauri.ts                 # 前端 Tauri invoke / Channel 封装
        ├── stores/
        │   ├── appStore.ts              # Zustand 全局状态（主机、多标签、断开/重连、底部面板）
        │   └── monitorStore.ts          # 按会话缓存的监控状态 Store（切换标签零刷新）
        ├── App.tsx                      # 主布局（左栏主机/监控 + 终端 + 右侧 AI 动态流 + 底部 SFTP + 右上角统一菜单）
        └── components/
            ├── HostSidebar.tsx          # 可折叠主机文件夹树 + 右键菜单
            ├── HostModal.tsx            # 新建/编辑 SSH 主机弹窗（含主机档案备注）
            ├── TerminalView.tsx         # xterm.js 终端（非活跃标签保活防闪烁 + 搜索 + 断开保留输出）
            ├── MonitorSidebar.tsx       # 增强左侧实时监控栏（PQ 徽章 + 异常条 + CPU/Mem/DiskIO/Inode + 主机档案弹窗 + 系统信息弹窗）
            ├── AiActivityPanel.tsx      # 终端右侧实时 AI 操作动态流（执行中脉冲卡片、筛选、Token 统计、展开摘要）
            ├── SftpPanel.tsx            # SFTP 文件面板 + 右键菜单 + 文本编辑器 + 权限/打包弹窗
            ├── McpModal.tsx             # 内置 MCP Server 启停、6 项细粒度权限、JSON 复制与审计日志
            ├── AppMenuModals.tsx        # 统一设置中心、帮助速查与账号登录入口弹窗
            ├── LockScreen.tsx           # 启动密码解锁屏（Argon2id 验证、防暴力冷却、清空重置确认）
            ├── SecurityModal.tsx        # 数据加密与启动锁管理（开关密码、改密、闲置自动锁定、立即锁定）
            ├── LicenseModal.tsx         # 升级与云服务说明弹窗（本地永久免费 + 账号登录校验云服务）
            └── UpdateModal.tsx          # 应用内自动更新弹窗（Ed25519 验签下载进度与一键重启更新）
```

---

## 3. 已完成功能清单

### 3.1 内置 MCP v2（4 大低 Token 核心工具，面向 AI 运维深度优化）
- **极简 4 工具架构**（Schema Token 较 19 工具压降 70%+；全部改用紧凑文本/表格返回，响应 Token 节省 60%～80%）：
  1. **`server`**：
     - `list`：紧凑主机表，自动标记桌面端当前激活主机（`*`）、在线状态与主机档案摘要；
     - `inspect`：单连接并发一键体检（主机档案 + 自动异常告警 + CPU 四项细分/核数 + 内存/Cache/Swap + 磁盘/Inode/IO + 网卡 + TCP + 监听端口 + Top 进程 + 失败 Systemd 服务 + 异常容器）；
     - `sysinfo` / `disk_usage`（定位 Top 15 大目录）；
     - `note`（`append` / `replace`）：AI 部署或排障后自动在加密「主机档案」中记录项目路径、架构、端口与运维禁忌；
     - `tunnel_open` / `tunnel_list` / `tunnel_close`：一键开启/管理本机 `127.0.0.1` 到远端内网端口的 SSH 转发隧道（停止 MCP 时自动清理）。
  2. **`exec`**：
     - 支持单机、`hosts` 列表或 `group` 分组并发执行，内置高危命令拦截、ANSI 色码剥离、40%/60% 头尾智能截断；
     - 支持 `stdin` 喂入确认输入（适配带 `y/N` 或菜单提示的脚本）；
     - 支持 **`background: true` 后台长任务模式**（立即返回 `job_id`，通过 `exec(job_id)` 增量拉取日志尾部与退出码，支持 `cancel: true`，彻底避免 `docker build` / `apt` 触发 MCP 客户端超时）。
  3. **`file`**：
     - `ls` / `read`（支持 `start_line`/`end_line` 行号切片与 `grep` 过滤）/ `download`（单文件或目录打包拉取到本地）；
     - `write` / **`patch`（精准局部替换，默认自动生成 `.rustshell.bak.*` 备份）** / **`restore`（一键回滚最新或指定备份）**；
     - **`sudo: true` 安全提权**（非 `root` 账号读写 `/etc/nginx` 等系统配置，优先免密 `sudo -n`，需要密码时从本地 Vault 经 `stdin` 传给 `sudo -S`，密码绝不暴露）；
     - **`upload` 智能打包上传**（本地目录自动 `tar+gz` 流式上传并在远端 `mkdir -p` 解压，默认自动排除 `node_modules` / `.git` / `target` / `.DS_Store` / `__pycache__` / `.venv` 等目录）；
     - `mkdir` / `rm` / `chmod`。
  4. **`service`**：
     - 统一管理 `docker` / `compose` / `systemd` / `cron`（`list` / `logs` / `inspect` / `start` / `stop` / `restart` / `reload` / `up` / `down` / `pull` / `save`）；
     - `logs` 支持 `grep` / `since` / `tail`、自动去色码与连续重复行折叠（`[repeated xN]`）；`docker inspect` 与 `systemd inspect` 均做精简压缩。
- **桌面端 ↔ MCP 协同**：
  - 切换主机标签时自动同步 `active_host_id`，AI 省略 `host` 参数即指向当前激活主机；
  - 遇到空闲断线/僵尸会话（`Broken pipe` / `channel closed` 等）自动剔除并静默重连重试 1 次；
  - **右侧实时 AI 操作动态流（`AiActivityPanel.tsx`）**：基于 Tauri `mcp-updated` 事件毫秒级推送，支持执行中脉冲卡片、「全部 / 当前主机」筛选、累计调用/估算 Token 统计、点击展开返回摘要与一键启停 MCP。

### 3.2 全链路抗量子安全与本地加密锁
- **传输层抗量子（`russh 0.66`）**：默认优先协商 **NIST FIPS 203 `mlkem768x25519-sha256`**、`mlkem768nistp256-sha256`、`mlkem1024nistp384-sha384` 与 **`sntrup761x25519-sha512@openssh.com`**，自动兼容经典 `curve25519` / `ecdh` / `dh`；监控栏 IP 旁实时显示 **`PQ`** 盾牌徽章（悬停展示实际协商算法）。
- **存储层抗量子级信封加密（DEK + KEK）**：所有主机名、IP、端口、用户名、密码/私钥、主机档案 `notes`、分组名、SSH 指纹与 MCP Token 均采用 **AES-256-GCM（带 AAD）整行加密**落盘，`known_hosts` / `host_groups` 使用 **HMAC-SHA256 盲索引**；支持随时开关/修改启动密码（Argon2id 64MiB）、手动锁定、闲置自动锁定与清空重置。

### 3.3 增强实时监控栏（零 Agent，单次复合 `exec` + 切标签不刷新）
- **按会话持久化缓存（`monitorStore.ts`）**：多主机切换标签或切换侧边栏时保留所有指标与 40 点历史曲线，零白屏闪烁，断开/关闭时自动清理；
- **丰富运维指标**：
  - `PQ` 抗量子连接徽章、`系统信息` 详情弹窗、**`主机档案` 查看与手动编辑弹窗**；
  - 智能异常提醒条（CPU / 内存 / 磁盘 / Inode ≥ 85%、`iowait` ≥ 20%、`steal` ≥ 15%、高负载、`CLOSE_WAIT` 异常）；
  - CPU 总占用 + `usr / sys / io / st` 四项细分；内存实际已用 + Buff/Cache 分段条；交换分区；
  - 根分区磁盘占用 + 实时磁盘读写 `IO R/W` + 根分区 `Inode %` + 点击展开全部分区（自动过滤 `/snap` `/run` `/dev` `/sys` `/proc`）；
  - Top 5 进程表（按 CPU/内存排序）、多网卡勾选与速率柱状图、SSH RTT 折线图、TCP 状态统计与监听端口列表。

### 3.4 多标签终端、SFTP、极简菜单与自动更新
- **多标签 SSH 终端（`TerminalView.tsx`）**：`russh` PTY 双向流 + Tauri 二进制 Channel 零拷贝推送；非活跃标签保持布局尺寸避免切标签字体放大闪烁；支持 `⌘F` 终端搜索、右键复制粘贴与标签 7 项右键管理（复制/连接/连接全部/断开保留输出/关闭/关闭其他/关闭全部）。
- **同连接 SFTP 文件面板（`SftpPanel.tsx`）**：目录浏览、路径跳转、新建、重命名、单文件流式上传/下载、`rm -rf`、内置文本编辑器（`⌘S` 保存，2MB 限制）、可视化 `chmod` 与 `tar+gz` 打包上传/下载。
- **右上角极简统一菜单**：收起冗余按钮，仅保留单个菜单图标，内置 **登录 / 设置（MCP、安全锁、面板开关） / 检查软件更新 / 帮助 / 升级**。
- **应用内自动更新**：Tauri 2 Updater + Ed25519 验签（托管于 `https://rustshell.0800888.xyz/updates/latest.json`），内置 [.github/workflows/release.yml](file:///Users/admin/Documents/ssh软件/.github/workflows/release.yml) 跨平台发版流水线。

---

## 4. 常用开发与构建命令

```bash
# 校验整个 Rust Workspace 并运行全部单元测试
cargo test

# 校验前端 TypeScript 与打包构建
cd apps/desktop && pnpm build

# 启动 Tauri 桌面端开发模式
cd apps/desktop && pnpm tauri dev
```

---

## 5. 已知注意事项（避坑记录）

1. **禁止使用 `window.prompt()` / `window.confirm()`**：macOS WKWebView 默认静默拦截，所有交互弹窗必须使用 React 自定义组件。
2. **pnpm 12 构建脚本白名单**：`apps/desktop/pnpm-workspace.yaml` 已配置 `allowBuilds: { esbuild: true }`，不要删掉。
3. **非活跃终端标签禁止用 `display: none`**：必须使用 `absolute inset-0` + `invisible opacity-0 pointer-events-none`，否则 xterm WebGL 画布会因容器坍缩为 `0×0` 在切回时字体放大闪烁。
4. **SFTP 与监控共享连接**：所有新增 SSH 子操作均应复用 `SshSessionHandle::exec_command` / `exec_checked` / `exec_with_timeout`，不要重复建 TCP 连接。

---

## 6. 后续功能路线图（Roadmap）

1. **AI 写操作桌面端审批门禁**：在右侧 `AiActivityPanel` 中支持开启「写操作需人工一键允许/拒绝（或本次会话信任）」模式，实现更安全的人机共驾。
2. **云账号体系与多设备端到端加密同步**：基于 SQLite `updated_at` / `deleted_at` 实现主机配置、分组与主机档案的跨设备零知识同步。
3. **海外服务器加速节点（`crates/transport`）**：补齐代理 / JumpHost 跳板机，并基于 QUIC 或 KCP+FEC 提供低延迟跨国中继加速。
4. **智能命令历史与终端个性化**：SQLite + FTS5 命令历史检索、终端主题与背景自定义。
