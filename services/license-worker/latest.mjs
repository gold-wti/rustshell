// Tauri v2 自动更新清单 (https://rustshell.0800888.xyz/updates/latest.json)
// 发布新版本时，更新 version / notes / pub_date 并在 platforms 中填入各平台 .tar.gz / .exe 下载地址与 .sig 签名内容
export default {
  version: "0.1.0",
  notes: "RustShell 0.1.0 公测版：全量加密存储、SSH/SFTP、Docker 工作台、数据库管理、内置 MCP Server 与双证书授权体系。",
  pub_date: "2026-12-09T04:50:00Z",
  platforms: {
    // 示例（发布 0.2.0 时取消注释并替换 URL 与 .sig 内容）：
    // "darwin-aarch64": {
    //   signature: "<RustShell.app.tar.gz.sig 文件内容>",
    //   url: "https://dl.0800888.xyz/releases/v0.2.0/RustShell_aarch64.app.tar.gz",
    // },
    // "darwin-x86_64": {
    //   signature: "<RustShell.app.tar.gz.sig 文件内容>",
    //   url: "https://dl.0800888.xyz/releases/v0.2.0/RustShell_x64.app.tar.gz",
    // },
    // "windows-x86_64": {
    //   signature: "<RustShell_0.2.0_x64-setup.exe.sig 文件内容>",
    //   url: "https://dl.0800888.xyz/releases/v0.2.0/RustShell_0.2.0_x64-setup.exe",
    // },
  },
};
