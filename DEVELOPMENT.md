# RustShell 开发文档（AI & 开发者速览）

> 用 **Rust + Tauri 2.x + React + xterm.js** 重写 FinalShell，目标打造轻量、高性能、跨平台的 SSH / SFTP / 服务器实时监控桌面客户端。

---

## 1. 技术栈与核心设计原则

- **桌面框架**：Tauri 2.x（已开启 `protocol-asset` 供未来终端本地背景图使用；已集成 `tauri-plugin-dialog`）
- **Rust 后端**：Cargo Workspace，`tokio` 异步运行时
  - SSH / SFTP：`russh` 0.50（纯 Rust 全异步）+ `russh-sftp` 2.4 + `tar` + `flate2`
  - 数据库引擎：`sqlx` 0.8（纯 Rust 全异步，支持 MySQL / PostgreSQL，`tls-rustls-ring`）
  - 内置 MCP Server：`axum` 0.8（Streamable HTTP `127.0.0.1:<port>/mcp`，Bearer Token 鉴权，实时细粒度权限）
  - 存储与加密：`rusqlite`（`bundled`）+ `argon2` + `aes-gcm`
  - 会话注册表：`dashmap`
- **Web 前端**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand + `@xterm/xterm`（WebGL 自动降级）+ `lucide-react`
- **核心架构原则**：
  1. **核心与 UI 彻底解耦**：业务逻辑全部下沉到 `crates/*`，`apps/desktop/src-tauri` 仅作薄胶水层。
  2. **单连接多路复用**：每个 `SshSessionHandle` 持有一个 `russh::client::Handle`，终端 PTY、SFTP 子系统（`OnceCell` 懒加载复用）、监控采集与打包传输（`exec` 通道）全部复用同一条 SSH 连接。
  3. **传输层抽象**：`crates/transport` 抽象统一 `AsyncStream`，上层 `russh` 不直接依赖 `TcpStream`，便于后续无缝接入代理/跳板机、QUIC 或 KCP+FEC 海外加速。
  4. **同步字段预留**：SQLite 所有业务表统一使用 UUID 主键 + `updated_at` + `deleted_at`（软删除墓碑），便于后续实现多设备增量同步。

---

## 2. 目录结构

```text
.
├── Cargo.toml                           # Workspace 根配置与共享依赖
├── DEVELOPMENT.md                       # 本文档
├── crates/
│   ├── core/                            # 数据模型、SQLite、凭据加密 Vault
│   │   └── src/{lib,model,crypto,db}.rs
│   ├── license/                         # Ed25519 双证书授权引擎（远程策略 + 离线激活码 + 签发 CLI）
│   │   └── src/{lib.rs,bin/license_keygen.rs}
│   ├── transport/                       # 传输层抽象（直连 TCP_NODELAY；预留代理/QUIC/KCP）
│   │   └── src/lib.rs
│   ├── ssh/                             # SSH 会话池、PTY、SFTP、监控采集、Docker 管理、打包传输、本地端口转发隧道
│   │   └── src/{lib,manager,sftp,monitor,ops,docker}.rs
│   ├── db/                              # 基于 sqlx 的 MySQL / PostgreSQL 异步查询引擎
│   │   └── src/lib.rs
│   └── mcp/                             # 内置 Streamable HTTP MCP Server（16 个工具 + 8 项实时权限 + 审计日志）
│       └── src/lib.rs
└── apps/desktop/                        # Tauri 2.x 桌面应用
    ├── package.json
    ├── pnpm-workspace.yaml              # pnpm 12 允许 esbuild 构建脚本
    ├── src-tauri/
    │   ├── tauri.conf.json
    │   ├── capabilities/default.json
    │   ├── icons/icon.png
    │   └── src/{main,lib}.rs            # Tauri Commands + 二进制 Channel
    └── src/
        ├── api/tauri.ts                 # 前端 Tauri invoke / Channel 封装
        ├── stores/appStore.ts           # Zustand 全局状态（主机、多标签、断开/重连、底部面板）
        ├── App.tsx                      # 主布局（左栏主机/监控/数据库 + 多标签右键菜单 + 底部运维栏）
        └── components/
            ├── HostSidebar.tsx          # 可折叠主机文件夹树 + 右键菜单
            ├── HostModal.tsx            # 新建/编辑 SSH 主机弹窗
            ├── TerminalView.tsx         # xterm.js 终端（二进制 Channel + Fit + WebGL + 断开保留输出）
            ├── MonitorSidebar.tsx       # FinalShell 风格左侧实时监控栏 + 系统信息弹窗
            ├── SftpPanel.tsx            # SFTP 面板 + 右键菜单 + 文本编辑器 + 权限/打包弹窗
            ├── OpsPanel.tsx             # Docker / Systemd 底部快捷管理（含一键打开 Docker 工作台入口）
            ├── DockerWorkspace.tsx      # 独立全屏 Docker 工作台 Tab（概览/容器/编排/镜像/网络/存储卷/配置）
            ├── DockerCreateModal.tsx    # 可视化创建容器弹窗（端口/挂载/环境变量/CMD/特权模式/命令预览）
            ├── DockerInspectModal.tsx   # 容器详情 Inspect 弹窗（概览/环境变量/挂载卷/网络/JSON + SFTP 联动）
            ├── LogViewerModal.tsx       # 带 PTY 防残留的实时日志弹窗（行数切换/时间戳/过滤/复制）
            ├── CronPanel.tsx            # Crontab 可视化编辑器 + 源码模式
            ├── DbSidebar.tsx            # 数据库连接列表与右键菜单
            ├── DbConnModal.tsx          # 新建/编辑数据库连接（支持选择 SSH 隧道主机）
            ├── DbWorkspace.tsx          # 独立数据库工作区 Tab（库表树 + SQL 编辑器 + 分页/结构/导出）
            ├── McpModal.tsx             # 内置 MCP Server 启停、权限档位/细粒度勾选、JSON 复制与审计日志
            ├── LockScreen.tsx           # 启动密码解锁屏（Argon2id 验证、防暴力冷却、清空重置确认）
            ├── SecurityModal.tsx        # 数据加密与启动锁管理（开关密码、改密、闲置自动锁定、立即锁定）
            ├── LicenseModal.tsx         # 授权与权益中心（公测/Pro 买断/云服务年费状态、设备指纹、离线激活码与策略同步）
            └── UpdateModal.tsx          # 应用内自动更新弹窗（Ed25519 验签下载进度与一键重启更新）
```

---

## 3. 已完成功能清单

- **应用内自动更新（Tauri 2 Updater + Cloudflare）**：
  - 集成 `tauri-plugin-updater` + `tauri-plugin-process`，更新清单托管在 `https://rustshell.0800888.xyz/updates/latest.json`（与授权 Worker 共用），安装包支持 Ed25519 签名校验（私钥保存在 `.secrets/updater.key`，已加入 `.gitignore`）。
  - 解锁后静默检查新版本，有更新时顶栏显示「更新 vX.Y.Z」，并支持在「授权」弹窗手动触发「检查软件更新」；已内置 [.github/workflows/release.yml](file:///Users/admin/Documents/ssh软件/.github/workflows/release.yml) 跨平台自动发版流水线。
- **双证书商业化授权体系（Ed25519 远程策略 + 离线激活码）**：
  - 三层权益分离：**基础功能永久免费**（SSH / SFTP / 主机管理 / 基础监控 / Systemd / Crontab / 加密锁）、**Pro 高级功能永久买断**（Docker 工作台 / 数据库管理 / 内置 MCP Server / SFTP 打包传输）、**云服务按年续费**（多设备加密云同步 / 海外加速节点）。
  - 支持公测期全功能限免与未来**一键远程切换正式收费**：通过编译期注入 `RUSTSHELL_LICENSE_PUBKEY` 与 `RUSTSHELL_POLICY_URL`（托管静态签名 `policy.json`），所有已发布版本启动时静默验签更新策略；配合加密 SQLite `app_meta_enc` 持久化策略缓存与单调时钟防回拨保护。
  - 内置发码与签发 CLI：`cargo run -p finalshell-license --bin license-keygen -- init | sign-license | sign-policy | verify-license | verify-policy`。
- **全量数据加密 & 启动密码锁（信封加密 DEK + KEK）**：
  - 所有本地业务数据（主机名、IP、端口、用户名、密码/私钥、分组名、SSH 指纹、数据库连接、MCP Token）全部采用 **AES-256-GCM（带 AAD）整行加密**落盘，`known_hosts` / `host_groups` 使用 **HMAC-SHA256 盲索引**，旧版明文库自动原子迁移并彻底清除历史明文页面与 WAL 残留。
  - 顶栏「安全」入口支持**随时开启 / 修改 / 关闭启动密码**（Argon2id 64MiB 派生 KEK 包装 32B DEK，开启后安全覆写删除磁盘 `vault.key`；无密码无法解密任何数据）。
  - 后端强门禁：未解锁时 `Database` 与 `MCP Server` 均不启动，所有业务 IPC 一律拦截；支持顶栏**一键手动锁定**、**闲置 5/15/30/60 分钟自动锁定**、连续输错防暴力冷却与「输入 RESET 清空重置」。
- **内置 MCP Server（供 AI 客户端调用）**：
  - 本地 Streamable HTTP 服务（默认 `http://127.0.0.1:17920/mcp` + Bearer Token），共享桌面端 SSH / DB 连接池，绝不暴露原始密码/私钥。
  - 桌面端右上角 `MCP` 窗口支持：**一键启停**、端口与 Token 管理、**「只读模式 / 所有权限」两档预设** + **8 项细粒度权限复选框实时生效**、一键复制 AI 客户端接入 JSON、实时 AI 调用审计日志。
- **主机管理 & 加密存储**：主机增删改查、可折叠文件夹分组（`host_groups` 表持久化 + 右键菜单新建/重命名/删除文件夹与移动主机）、密码 / 私钥认证、SQLite WAL 持久化、AES-256-GCM 凭据加密。
- **多标签 SSH 终端 & 标签右键管理**：`russh` PTY 双向流 + Tauri 2 二进制 `Channel<InvokeResponseBody>` 零拷贝推送 + 自动 resize；支持从 Docker 卡片复用宿主机连接一键新开容器独立终端 Tab；顶部标签右键菜单支持 **复制标签 / 连接 / 连接全部 / 断开（保留输出） / 关闭 / 关闭其他 / 关闭全部**。
- **Docker 完整管理工作台（双形态：底部快捷抽屉 + 独立全屏 `DockerWorkspace` 标签页）**：
  - 零 Agent 直连 SSH 执行并采用 `--format '{{json .}}'` 解析，宿主机重连后自动跟随最新 SSH 会话
  - **容器**：状态计数筛选（所有/已启动/已停止）、表格/卡片视图切换、自动刷新（5s/10s/30s）、异步 CPU%/内存% 监控、IP/编排项目/端口展示；单容器支持终端、实时日志、启停/重启/暂停/恢复/强杀/重命名/详情 Inspect/删除；底部批量操作栏与一键清理；可视化创建容器（端口/挂载/环境变量/CMD/特权模式 + `docker run` 预览）
  - **编排 (Compose)**：项目列表、`up -d`/`down`/`restart`/`pull`、**新建编排**（自动建目录 + 写 YAML + 启动）与**在线编辑 YAML 并重新部署**
  - **镜像 / 网络 / 存储卷**：镜像拉取、删除/强删、清理、使用状态识别与一键创建容器；网络与存储卷列表/新建/删除/清理；存储卷与容器挂载点支持**一键跳转 SFTP 打开宿主机目录**
  - **概览 & 配置**：Docker 版本、资源计数与 `docker system df` 磁盘占用；在线编辑 `/etc/docker/daemon.json`（内置镜像加速源与日志切割预设）并一键重启 Docker 服务
- **Systemd / 定时任务快捷管理（底部多功能面板：`文件 (SFTP)` | `Docker` | `Systemd` | `定时任务`）**：
  - Systemd：极简响应式卡片网格 + 搜索与状态筛选、实时 `journalctl -f` 日志流、重启、启动/停止
  - 定时任务（Crontab 可视化编辑器，`CronPanel.tsx`）：常用周期预设、5 段可视化输入、实时中文执行说明预览、一键启用/禁用、删除与源码模式（通过 SSH stdin 管道安全写入 `crontab -`）
  - 实时日志弹窗（`LogViewerModal`）：带 PTY 防远端僵尸进程、支持历史行数切换（200/500/1000）、Docker 时间戳开关、暂停滚动、关键词过滤、复制与清空
- **FinalShell 风格左侧实时监控栏**（零 Agent，单次复合 `exec` 采集）：
  - IP 一键复制、`系统信息` 详情弹窗（OS / 内核 / 架构 / CPU 型号核数 / 内存 / 运行时间）
  - 运行天数、1/5/15 分钟负载、CPU / 内存 / 交换 / 根分区磁盘 `/` 彩色进度条
  - Top 进程紧凑表（支持点击表头按 CPU / 内存排序）
  - **多网卡实时速度监控**（下拉可多选多个网卡同时监控，SVG 红/绿柱状走势图）
  - SSH 采样 RTT 延迟折线图、**TCP 连接状态统计（活跃/TW/监听/CW）+ 监听端口列表（端口/进程/监听范围）**
- **数据库管理（Phase 1：MySQL / PostgreSQL + 自动 SSH 隧道）**：
  - 左侧栏 `主机 | 监控 | 数据库` 切换，支持数据库配置加密存储（`db_connections` 表）与绑定任意已有 SSH 主机自动拉起/复用本地端口转发隧道（`LocalTunnel`）。
  - 右侧主工作区独立数据库 Tab（`DbWorkspace.tsx`）：左侧库/表树、顶部 SQL 编辑器（`⌘↵` 执行）、底部查询结果分页浏览与表结构查看、执行耗时统计及一键导出 CSV / JSON。
  - Phase 2 预留：Redis（`SCAN` 前缀树 + 键值编辑 + TTL）、SQL 历史与单元格内联修改。
- **同连接 SFTP 文件管理**：
  - 目录浏览、路径跳转、新建文件夹/空文件、重命名、单文件流式上传/下载、删除、`rm -rf` 快速删除
  - **内置远程文本编辑器**（双击文件或右键打开，`⌘S / Ctrl+S` 保存，限制 2MB）
  - **可视化文件权限 (`chmod`)**（r/w/x 复选框 + 八进制同步 + 目录递归 `-R`）
  - **打包传输（高级版）**：`tar + gzip` 流式管道，支持打包上传本地文件夹并在远端自动解压、打包下载远端目录并在本地自动解压

---

## 4. 常用开发与构建命令

```bash
# 校验整个 Rust Workspace
cargo check

# 校验前端 TypeScript 与构建
cd apps/desktop && pnpm build

# 启动 Tauri 桌面端开发模式
cd apps/desktop && pnpm tauri dev
```

---

## 5. 已知注意事项（避坑记录）

1. **禁止使用 `window.prompt()` / `window.confirm()`**：macOS WKWebView 默认静默拦截，所有交互弹窗必须使用 React 自定义组件。
2. **pnpm 12 构建脚本白名单**：`apps/desktop/pnpm-workspace.yaml` 已配置 `allowBuilds: { esbuild: true }`，不要删掉。
3. **SFTP 与监控共享连接**：所有新增 SSH 子操作（如进程管理、端口监听）均应复用 `SshSessionHandle::exec_command` / `exec_checked`，不要重复建 TCP 连接。
4. **本地加密密钥**：`src-tauri/src/lib.rs` 在 `app_data_dir/vault.key` 自动生成每机随机 32 字节密钥（`0600` 权限），并兼容无缝重加密迁移旧版固定密钥数据；未来做多设备云同步时再升级为用户主密码派生。

---

## 6. 后续功能路线图（Roadmap）

1. **智能命令输入框（专业版/高级版）**：
   - 终端底部命令输入框、SQLite + FTS5 无限制命令历史与路径历史、历史命令左右键分词选中替换、路径弹窗选择、快捷命令管理。
2. **高级进程与网络端口监控（高级版）**：
   - 点击监控栏进程表弹出全量进程管理（搜索/排序/`kill`）及 `ss -tunap` 进程监听端口与连接状态视图。
3. **外观与终端个性化（专业版）**：
   - 本地图片设为终端背景（利用已开启的 `asset://` + `xterm.js` `allowTransparency`）、透明度/模糊度调节、亮色/暗色主题切换。
4. **多设备自动同步**：
   - 基于 SQLite `updated_at` / `deleted_at` 实现端到端加密增量同步（支持 WebDAV / S3 / 自建服务），覆盖主机配置、命令历史、路径历史、快捷命令与参数历史。
5. **海外服务器加速（`crates/transport`）**：
   - 先补齐代理 / JumpHost 跳板机；再基于 `quinn`（QUIC + BBR）或 `tokio-kcp` + `reed-solomon-erasure` 实现单文件自动部署的双边加速隧道。
