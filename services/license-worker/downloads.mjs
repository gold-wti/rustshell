// 白名单下载映射（仅代理指定发行版文件，防止被滥用为开放代理）
export const DOWNLOADS = {
  "RustShell_0.1.0_aarch64.dmg": {
    id: "1C1pCYF52sVEExDZ1coErgbJPTq3Hob3S",
    contentType: "application/x-apple-diskimage",
    size: 9367067,
  },
  "RustShell_0.1.0_x64.dmg": {
    id: "1-gE54wAe_0GcILFLGHRfwU-NedXjofHv",
    contentType: "application/x-apple-diskimage",
    size: 9719119,
  },
  "RustShell_0.1.0_x64-setup.exe": {
    id: "1-k8eaxWUbs6cpyXNHrR1DOll9CAOvZdk",
    contentType: "application/vnd.microsoft.portable-executable",
    size: 6447028,
  },
  "RustShell_aarch64.app.tar.gz": {
    id: "185cAdwU7CKH3KevVEB2VhfBh_bAcYTuU",
    contentType: "application/gzip",
    size: 9671408,
  },
  "RustShell_x64.app.tar.gz": {
    id: "1pMu5c7anmKVUadGNqVQXluiVkjSC2yIp",
    contentType: "application/gzip",
    size: 9935575,
  },
};
