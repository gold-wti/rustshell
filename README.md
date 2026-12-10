<div align="center">

# RustShell

**新一代 AI 运维 SSH 客户端 · 支持抗量子加密 · 开源且本地全功能永久免费**

基于 **Rust + Tauri 2.x + React + xterm.js** 原生构建，内置低 Token MCP Server，全面适配 **Codex、Claude、Cursor、Antigravity** 等所有支持 MCP 的 AI 客户端。

[![Website](https://img.shields.io/badge/Website-rustshell.0800888.xyz-0ea5e9?style=flat-square)](https://rustshell.0800888.xyz)
[![Release](https://img.shields.io/badge/Release-v0.1.1-10b981?style=flat-square)](https://github.com/gold-wti/rustshell/releases)
[![License](https://img.shields.io/badge/License-MIT-818cf8?style=flat-square)](https://github.com/gold-wti/rustshell)
[![PQC](https://img.shields.io/badge/SSH-ML--KEM--768%20PQC-f59e0b?style=flat-square)](#核心特性)

[官方网站与国内直连下载](https://rustshell.0800888.xyz) · [GitHub Releases](https://github.com/gold-wti/rustshell/releases)

</div>

---

## 为什么选择 RustShell？

在 AI 时代，传统的「切终端 → 翻日志 → 复制报错 → 问 AI → 贴回终端」已经过于割裂；同时，把生产服务器 Root 密码和私钥交给云端或闭源黑盒软件又令人担忧。

**RustShell** 从底层协议、加密存储到 MCP 工具链为 **AI 运维时代** 原生设计：
- **完全开源透明**：基于 MIT 协议开源，所有密码、私钥与配置仅加密保存在本机，永不上传，也永不暴露给大模型。
- **极致轻量原生**：纯 Rust 异步内核（`tokio` + `russh`），安装包仅 **~8.4 MB**，告别 Electron 动辄 500MB+ 的内存占用。
- **本地全功能永久免费**：免登录打开即用，不限主机数、不阉割任何本地功能。

---

## 核心特性

### 1. 内置低 Token AI MCP Server（全面适配所有 MCP 客户端）
- 基于标准 Streamable HTTP 协议（默认 `http://127.0.0.1:17920/mcp` + Bearer Token），一键复制配置即可接入 **Codex、Claude、Cursor、Antigravity** 等所有支持 MCP 的 AI 客户端。
- 专为大模型优化的 **`server / exec / file / service`** 四大低 Token 核心工具，支持 `sudo`、后台长任务与内网隧道。
- **实时权限管控与审计**：支持只读模式 / 细粒度权限实时勾选；右侧 **AI 操作动态流** 实时展示每一次 AI 调用、目标主机与耗时，原始密码与私钥全程零暴露。

### 2. 抗量子加密 SSH + 全量本地信封加密
- **抗量子密钥交换**：传输层优先协商 NIST 标准 **`ML-KEM-768 + X25519`** 混合抗量子算法，前瞻抵御「先截获密文、未来量子计算解密」威胁。
- **全量本地加密落盘**：主机地址、端口、账号、密码、私钥、分组与 SSH 指纹全部采用 **`AES-256-GCM (AAD)`** 整行加密，配合 `HMAC-SHA256` 盲索引。
- **强门禁启动锁**：支持 `Argon2id` 启动密码锁（DEK + KEK 信封加密）、闲置自动锁定与防暴力冷却，未解锁时后端拒绝一切业务请求。

### 3. 单连接复用终端、SFTP 与零 Agent 实时监控
- **WebGL 极速多标签终端**：Tauri 2 二进制 Channel 零拷贝推流，支持多标签管理与断开保留输出。
- **同连接 SFTP 文件管理**：与终端共享同一条 SSH 连接，支持目录浏览、双击在线文本编辑、可视化 `chmod` 与 `tar + gzip` 过滤打包传输。
- **零 Agent 增强监控**：单次复合采集 CPU 细分、内存缓存、磁盘 IO / Inode、Top 进程、多网卡实时速率、SSH RTT 延迟与异常告警，远端服务器免装任何守护进程。

---

## 快速下载

- **官网国内加速直连**：https://rustshell.0800888.xyz/#download
- **GitHub Releases**：https://github.com/gold-wti/rustshell/releases

> **macOS 首次打开提示**：公测未公证版本首次打开如提示「已损坏」或无法验证开发者，请在终端执行：
> ```bash
> xattr -cr /Applications/RustShell.app
> ```

---

## 30 秒接入 AI 客户端（MCP）

1. 在 RustShell 顶栏打开 **MCP** 设置并启动本地服务，复制你的本地 Token。
2. 将以下配置添加到 **Codex、Claude、Cursor、Antigravity** 或任意支持 MCP 的客户端配置中：

```json
{
  "mcpServers": {
    "rustshell": {
      "url": "http://127.0.0.1:17920/mcp",
      "headers": {
        "Authorization": "Bearer <你的本地 Token>"
      }
    }
  }
}
```

现在你可以直接用自然语言让 AI 帮你排查线上日志、检查磁盘 Inode、重启服务或执行部署，同时在 RustShell 右侧实时监督每一步操作。

---

## 本地从源码构建

### 环境要求
- Rust stable（`rustup`）
- Node.js 20+ 与 `pnpm`（12+）
- Linux 构建需安装 Tauri 2 系统依赖（`libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf` 等）

### 构建命令

```bash
# 1. 安装前端依赖
cd apps/desktop && pnpm install

# 2. 启动开发模式
pnpm tauri dev

# 3. 打包 Release 安装包
pnpm tauri build
```

---

## 开源协议与说明

- 本项目基于 **MIT License** 开源，桌面端所有本地功能永久免费、免登录即用。
- 未来将陆续推出端到端加密多设备云同步（基础额度免费）及海外低延迟加速节点等可选云服务，仅通过账号独立鉴权，绝不影响本地任何免费功能。

如果 RustShell 对你的日常运维和 AI 工作流有帮助，欢迎点一个 **Star** ⭐！
