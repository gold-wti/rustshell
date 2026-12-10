// RustShell 官方宣传主页（托管在 Cloudflare Workers 边缘节点）
export const LANDING_HTML = `<!DOCTYPE html>
<html lang="zh-CN" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RustShell — 为现代运维打造的极速 Rust SSH 工作台</title>
  <meta name="description" content="Rust + Tauri 2.x 驱动的轻量级跨平台 SSH / SFTP / 实时监控 / Docker 工作台 / 数据库管理 / AI MCP Server 桌面客户端，全量 AES-256-GCM 本地加密。" />
  <style>
    :root {
      --bg: #050608;
      --bg-elevated: #0b0d12;
      --bg-card: rgba(17, 20, 28, 0.72);
      --border: rgba(255, 255, 255, 0.08);
      --border-strong: rgba(255, 255, 255, 0.16);
      --text: #f4f5f7;
      --text-muted: #949ba8;
      --text-dim: #646b78;
      --sky: #38bdf8;
      --indigo: #818cf8;
      --emerald: #34d399;
      --amber: #fbbf24;
      --radius: 14px;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    html { scroll-behavior: smooth; background: var(--bg); color: var(--text); }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
      overflow-x: hidden;
    }
    code, pre, .mono {
      font-family: "JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace;
    }
    a { color: inherit; text-decoration: none; }

    /* Ambient background glow */
    .bg-glow {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 0;
      background:
        radial-gradient(60% 45% at 50% -10%, rgba(56, 189, 248, 0.16), transparent 70%),
        radial-gradient(40% 35% at 85% 15%, rgba(129, 140, 248, 0.12), transparent 70%),
        radial-gradient(35% 30% at 15% 40%, rgba(52, 211, 153, 0.07), transparent 70%);
    }
    .grid-overlay {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 0;
      background-image:
        linear-gradient(to right, rgba(255, 255, 255, 0.025) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(255, 255, 255, 0.025) 1px, transparent 1px);
      background-size: 64px 64px;
      mask-image: radial-gradient(ellipse 80% 60% at 50% 0%, #000 35%, transparent 100%);
    }

    .container {
      position: relative;
      z-index: 1;
      max-width: 1140px;
      margin: 0 auto;
      padding: 0 24px;
    }

    /* Navbar */
    .nav {
      position: sticky;
      top: 0;
      z-index: 50;
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      background: rgba(5, 6, 8, 0.72);
      border-bottom: 1px solid var(--border);
    }
    .nav-inner {
      max-width: 1140px;
      margin: 0 auto;
      padding: 0 24px;
      height: 64px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 600;
      font-size: 16px;
      letter-spacing: -0.02em;
    }
    .brand-icon {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      background: linear-gradient(135deg, #0ea5e9, #6366f1);
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 0 24px rgba(56, 189, 248, 0.35);
      font-weight: 700;
      font-size: 14px;
      color: #fff;
    }
    .nav-links {
      display: flex;
      align-items: center;
      gap: 28px;
      font-size: 13.5px;
      color: var(--text-muted);
    }
    .nav-links a:hover { color: var(--text); }
    .nav-actions { display: flex; align-items: center; gap: 10px; }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border-radius: 10px;
      font-size: 13.5px;
      font-weight: 500;
      padding: 9px 16px;
      cursor: pointer;
      transition: all 0.18s ease;
      border: 1px solid transparent;
    }
    .btn-primary {
      background: linear-gradient(180deg, #f8fafc 0%, #e2e8f0 100%);
      color: #090b10;
      box-shadow: 0 1px 0 rgba(255,255,255,0.8) inset, 0 8px 24px rgba(56, 189, 248, 0.2);
    }
    .btn-primary:hover {
      transform: translateY(-1px);
      background: #ffffff;
      box-shadow: 0 12px 30px rgba(56, 189, 248, 0.28);
    }
    .btn-secondary {
      background: rgba(255, 255, 255, 0.05);
      border-color: var(--border-strong);
      color: var(--text);
    }
    .btn-secondary:hover {
      background: rgba(255, 255, 255, 0.1);
      border-color: rgba(255, 255, 255, 0.24);
    }
    .btn-lg { padding: 12px 22px; font-size: 14.5px; border-radius: 12px; }

    /* Hero */
    .hero {
      padding: 88px 0 48px;
      text-align: center;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 14px;
      border-radius: 999px;
      border: 1px solid rgba(56, 189, 248, 0.3);
      background: rgba(56, 189, 248, 0.08);
      color: #bae6fd;
      font-size: 12.5px;
      margin-bottom: 24px;
    }
    .pill-dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: var(--emerald);
      box-shadow: 0 0 10px var(--emerald);
    }
    h1 {
      font-size: clamp(36px, 6vw, 62px);
      font-weight: 700;
      line-height: 1.12;
      letter-spacing: -0.035em;
      max-width: 860px;
      margin: 0 auto 20px;
      background: linear-gradient(180deg, #ffffff 30%, #94a3b8 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .hero-sub {
      font-size: clamp(15px, 2vw, 18px);
      color: var(--text-muted);
      max-width: 680px;
      margin: 0 auto 32px;
      line-height: 1.7;
    }
    .hero-cta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 12px;
      margin-bottom: 18px;
    }
    .hero-meta {
      font-size: 12.5px;
      color: var(--text-dim);
    }

    /* Interactive App Preview Window */
    .preview-wrap {
      margin: 48px auto 0;
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: #090b10;
      box-shadow:
        0 30px 90px rgba(0, 0, 0, 0.75),
        0 0 0 1px rgba(56, 189, 248, 0.08),
        0 -1px 40px rgba(56, 189, 248, 0.08);
      overflow: hidden;
      text-align: left;
    }
    .win-bar {
      height: 42px;
      padding: 0 14px;
      background: #0d1017;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .win-dots { display: flex; gap: 7px; }
    .win-dots span { width: 11px; height: 11px; border-radius: 999px; }
    .dot-r { background: #ef4444; opacity: 0.85; }
    .dot-y { background: #f59e0b; opacity: 0.85; }
    .dot-g { background: #10b981; opacity: 0.85; }
    .win-tabs {
      display: flex;
      gap: 4px;
      overflow-x: auto;
    }
    .win-tab {
      border: 0;
      background: transparent;
      color: var(--text-muted);
      font-size: 12px;
      padding: 5px 12px;
      border-radius: 7px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
      transition: all 0.15s;
    }
    .win-tab:hover { background: rgba(255,255,255,0.05); color: var(--text); }
    .win-tab.active { background: rgba(255,255,255,0.1); color: #fff; }
    .tab-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--emerald); }
    .win-badges {
      display: flex;
      gap: 6px;
      font-size: 11px;
    }
    .mini-badge {
      padding: 2px 8px;
      border-radius: 6px;
      background: rgba(56, 189, 248, 0.12);
      color: var(--sky);
    }
    .mini-badge.green {
      background: rgba(52, 211, 153, 0.12);
      color: var(--emerald);
    }

    .win-body {
      display: grid;
      grid-template-columns: 230px 1fr;
      min-height: 360px;
    }
    .win-side {
      border-right: 1px solid var(--border);
      background: #0a0c12;
      padding: 14px;
      font-size: 12px;
    }
    .side-title {
      font-size: 11px;
      color: var(--text-dim);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      margin-bottom: 10px;
    }
    .metric-row { margin-bottom: 11px; }
    .metric-head {
      display: flex;
      justify-content: space-between;
      font-size: 11.5px;
      color: var(--text-muted);
      margin-bottom: 4px;
    }
    .bar-track {
      height: 5px;
      border-radius: 999px;
      background: rgba(255,255,255,0.07);
      overflow: hidden;
    }
    .bar-fill { height: 100%; border-radius: 999px; }
    .side-hosts {
      margin-top: 16px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
    }
    .host-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 8px;
      border-radius: 7px;
      color: var(--text-muted);
      margin-bottom: 3px;
    }
    .host-item.active { background: rgba(56, 189, 248, 0.12); color: #e0f2fe; }
    .win-main {
      padding: 18px 20px;
      background: #06080c;
      font-size: 12.5px;
      overflow-x: auto;
    }
    .pane { display: none; }
    .pane.active { display: block; }
    .term-line { margin-bottom: 6px; color: #cbd5e1; }
    .c-green { color: var(--emerald); }
    .c-sky { color: var(--sky); }
    .c-amber { color: var(--amber); }
    .c-dim { color: #64748b; }
    .c-indigo { color: var(--indigo); }
    .mock-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      margin-top: 8px;
    }
    .mock-table th, .mock-table td {
      text-align: left;
      padding: 8px 10px;
      border-bottom: 1px solid rgba(255,255,255,0.06);
    }
    .mock-table th { color: var(--text-dim); font-weight: 500; }
    .status-pill {
      display: inline-block;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 11px;
      background: rgba(52, 211, 153, 0.14);
      color: var(--emerald);
    }

    /* Metrics Strip */
    .stats {
      margin: 56px 0 88px;
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 16px;
    }
    .stat-card {
      padding: 22px 20px;
      border-radius: var(--radius);
      border: 1px solid var(--border);
      background: var(--bg-card);
    }
    .stat-val {
      font-size: 28px;
      font-weight: 700;
      letter-spacing: -0.03em;
      margin-bottom: 4px;
      background: linear-gradient(90deg, #fff, #94a3b8);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .stat-label { font-size: 13px; color: var(--text-muted); }

    /* Section Header */
    .sec-head {
      text-align: center;
      max-width: 660px;
      margin: 0 auto 48px;
    }
    .sec-eyebrow {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.12em;
      color: var(--sky);
      margin-bottom: 10px;
    }
    .sec-title {
      font-size: clamp(26px, 4vw, 38px);
      font-weight: 700;
      letter-spacing: -0.03em;
      margin-bottom: 12px;
    }
    .sec-desc { font-size: 15px; color: var(--text-muted); }

    /* Bento Grid */
    .bento {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 16px;
      margin-bottom: 96px;
    }
    .card {
      padding: 26px;
      border-radius: 16px;
      border: 1px solid var(--border);
      background: linear-gradient(180deg, rgba(20, 24, 34, 0.8), rgba(11, 13, 18, 0.85));
      transition: border-color 0.2s, transform 0.2s;
    }
    .card:hover {
      border-color: rgba(56, 189, 248, 0.35);
      transform: translateY(-2px);
    }
    .card-icon {
      width: 40px;
      height: 40px;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 16px;
      font-size: 18px;
      border: 1px solid rgba(255,255,255,0.08);
      background: rgba(255,255,255,0.04);
    }
    .card h3 {
      font-size: 16.5px;
      font-weight: 600;
      margin-bottom: 8px;
      letter-spacing: -0.01em;
    }
    .card p {
      font-size: 13.5px;
      color: var(--text-muted);
      line-height: 1.65;
    }
    .tag-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 14px;
    }
    .tag {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 6px;
      background: rgba(255,255,255,0.05);
      color: #cbd5e1;
      border: 1px solid rgba(255,255,255,0.06);
    }

    /* Pricing */
    .pricing {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 18px;
      margin-bottom: 96px;
    }
    .price-card {
      padding: 28px;
      border-radius: 18px;
      border: 1px solid var(--border);
      background: var(--bg-card);
      display: flex;
      flex-direction: column;
    }
    .price-card.featured {
      border-color: rgba(56, 189, 248, 0.45);
      background: linear-gradient(180deg, rgba(14, 165, 233, 0.1), rgba(11, 13, 18, 0.92));
      box-shadow: 0 20px 60px rgba(14, 165, 233, 0.12);
    }
    .price-badge {
      display: inline-block;
      align-self: flex-start;
      font-size: 11px;
      font-weight: 600;
      padding: 3px 10px;
      border-radius: 999px;
      margin-bottom: 14px;
    }
    .badge-free { background: rgba(255,255,255,0.08); color: #e2e8f0; }
    .badge-pro { background: rgba(56, 189, 248, 0.18); color: #7dd3fc; }
    .badge-cloud { background: rgba(129, 140, 248, 0.18); color: #c7d2fe; }
    .price-title { font-size: 20px; font-weight: 700; margin-bottom: 6px; }
    .price-num { font-size: 32px; font-weight: 700; letter-spacing: -0.03em; margin: 12px 0 6px; }
    .price-sub { font-size: 12.5px; color: var(--text-muted); margin-bottom: 20px; }
    .price-list { list-style: none; margin-bottom: 24px; flex: 1; }
    .price-list li {
      font-size: 13.5px;
      color: #cbd5e1;
      padding: 6px 0;
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }
    .check { color: var(--emerald); font-weight: 700; }

    /* Download Box */
    .download-box {
      padding: 44px 36px;
      border-radius: 20px;
      border: 1px solid var(--border-strong);
      background: linear-gradient(135deg, rgba(14, 165, 233, 0.12), rgba(99, 102, 241, 0.08) 50%, rgba(11, 13, 18, 0.95));
      text-align: center;
      margin-bottom: 72px;
    }
    .download-box h2 {
      font-size: clamp(24px, 3.5vw, 34px);
      font-weight: 700;
      letter-spacing: -0.03em;
      margin-bottom: 10px;
    }
    .download-box p {
      color: var(--text-muted);
      font-size: 14.5px;
      max-width: 560px;
      margin: 0 auto 28px;
    }
    .dl-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 12px;
      max-width: 780px;
      margin: 0 auto 20px;
    }
    .dl-card {
      padding: 16px;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: rgba(5, 6, 8, 0.65);
      text-align: left;
    }
    .dl-card strong { display: block; font-size: 14px; margin-bottom: 4px; }
    .dl-card span { font-size: 12px; color: var(--text-muted); }
    .tip-code {
      display: inline-block;
      margin-top: 8px;
      padding: 8px 14px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.45);
      border: 1px solid var(--border);
      font-size: 12px;
      color: #cbd5e1;
    }

    /* Footer */
    footer {
      border-top: 1px solid var(--border);
      padding: 32px 0 48px;
      font-size: 12.5px;
      color: var(--text-dim);
    }
    .footer-inner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .footer-links { display: flex; gap: 20px; }
    .footer-links a:hover { color: var(--text-muted); }

    @media (max-width: 900px) {
      .stats, .bento, .pricing, .dl-grid { grid-template-columns: 1fr; }
      .win-body { grid-template-columns: 1fr; }
      .win-side { border-right: 0; border-bottom: 1px solid var(--border); }
      .nav-links { display: none; }
    }
  </style>
</head>
<body>
  <div class="bg-glow"></div>
  <div class="grid-overlay"></div>

  <header class="nav">
    <div class="nav-inner">
      <a href="#" class="brand">
        <span class="brand-icon">&gt;_</span>
        <span>RustShell</span>
      </a>
      <nav class="nav-links">
        <a href="#features">核心特性</a>
        <a href="#security">数据安全</a>
        <a href="#pricing">版本与权益</a>
        <a href="#download">下载体验</a>
      </nav>
      <div class="nav-actions">
        <a href="#pricing" class="btn btn-secondary">永久免费</a>
        <a href="#download" class="btn btn-primary">立即下载</a>
      </div>
    </div>
  </header>

  <main class="container">
    <!-- Hero -->
    <section class="hero">
      <div class="pill">
        <span class="pill-dot"></span>
        <span>v0.1.0 现已发布 · 本地全部功能永久免费，免登录打开即用</span>
      </div>
      <h1>为现代运维打造的<br />极速 Rust SSH 工作台</h1>
      <p class="hero-sub">
        基于 Rust + Tauri 2.x 原生引擎重构。集多标签 SSH 终端、同连接 SFTP、零 Agent 实时监控、全屏 Docker 工作台、数据库管理与内置 AI MCP Server 于一体，全量本地 AES-256-GCM 加密。
      </p>
      <div class="hero-cta">
        <a href="#download" class="btn btn-primary btn-lg">免费下载 RustShell</a>
        <a href="#features" class="btn btn-secondary btn-lg">探索核心能力</a>
      </div>
      <div class="hero-meta">支持 macOS (Apple Silicon / Intel) · Windows · Linux · 无需注册账号</div>

      <!-- Interactive Product Preview -->
      <div class="preview-wrap">
        <div class="win-bar">
          <div class="win-dots">
            <span class="dot-r"></span>
            <span class="dot-y"></span>
            <span class="dot-g"></span>
          </div>
          <div class="win-tabs" role="tablist">
            <button class="win-tab active" data-pane="ssh"><span class="tab-dot"></span>prod-k8s-01 (SSH)</button>
            <button class="win-tab" data-pane="docker">Docker 工作台</button>
            <button class="win-tab" data-pane="db">PostgreSQL · 隧道</button>
            <button class="win-tab" data-pane="mcp">MCP Server</button>
          </div>
          <div class="win-badges">
            <span class="mini-badge">AES-256-GCM</span>
            <span class="mini-badge green">MCP Ready</span>
          </div>
        </div>

        <div class="win-body">
          <aside class="win-side">
            <div class="side-title">实时监控 · 零 Agent</div>
            <div class="metric-row">
              <div class="metric-head"><span>CPU (8 vCPU)</span><span class="mono c-sky">24.6%</span></div>
              <div class="bar-track"><div class="bar-fill" style="width:25%;background:#38bdf8;"></div></div>
            </div>
            <div class="metric-row">
              <div class="metric-head"><span>内存 6.8 / 16 GB</span><span class="mono c-green">42.5%</span></div>
              <div class="bar-track"><div class="bar-fill" style="width:43%;background:#34d399;"></div></div>
            </div>
            <div class="metric-row">
              <div class="metric-head"><span>磁盘 /</span><span class="mono c-amber">58.1%</span></div>
              <div class="bar-track"><div class="bar-fill" style="width:58%;background:#fbbf24;"></div></div>
            </div>
            <div class="metric-row">
              <div class="metric-head"><span>SSH RTT</span><span class="mono c-indigo">18 ms</span></div>
              <div class="bar-track"><div class="bar-fill" style="width:18%;background:#818cf8;"></div></div>
            </div>

            <div class="side-hosts">
              <div class="side-title">主机分组</div>
              <div class="host-item active"><span>prod-k8s-01</span><span class="mono">10.0.1.12</span></div>
              <div class="host-item"><span>db-primary-hk</span><span class="mono">10.0.2.8</span></div>
              <div class="host-item"><span>edge-gateway</span><span class="mono">172.16.0.4</span></div>
            </div>
          </aside>

          <div class="win-main mono">
            <div id="pane-ssh" class="pane active">
              <div class="term-line"><span class="c-green">root@prod-k8s-01</span>:<span class="c-sky">~/deploy</span># uname -a &amp;&amp; uptime</div>
              <div class="term-line c-dim">Linux prod-k8s-01 6.8.0-45-generic #45-Ubuntu SMP x86_64 GNU/Linux</div>
              <div class="term-line c-dim">12:48:02 up 142 days, 04:19, 1 user, load average: 0.32, 0.28, 0.24</div>
              <div class="term-line" style="margin-top:14px;"><span class="c-green">root@prod-k8s-01</span>:<span class="c-sky">~/deploy</span># ss -tulnp | head -n 4</div>
              <div class="term-line">LISTEN  0  4096  0.0.0.0:443    users:(("nginx",pid=1142,fd=6))</div>
              <div class="term-line">LISTEN  0  4096  127.0.0.1:5432 users:(("postgres",pid=2091,fd=5))</div>
              <div class="term-line">LISTEN  0  4096  0.0.0.0:22     users:(("sshd",pid=884,fd=3))</div>
              <div class="term-line" style="margin-top:14px;"><span class="c-sky">[SFTP 复用同连接]</span> /var/www/app · 支持双击编辑 / chmod 可视化 / tar+gzip 打包传输</div>
            </div>

            <div id="pane-docker" class="pane">
              <div class="c-sky" style="margin-bottom:8px;">Docker 工作台 · 宿主机 prod-k8s-01（容器 / Compose / 镜像 / 网络 / 存储卷）</div>
              <table class="mock-table">
                <thead>
                  <tr><th>容器名</th><th>镜像</th><th>状态</th><th>CPU / 内存</th><th>端口</th></tr>
                </thead>
                <tbody>
                  <tr><td>api-gateway</td><td class="c-dim">nginx:1.27-alpine</td><td><span class="status-pill">running</span></td><td>1.2% / 48MB</td><td class="c-sky">443-&gt;443</td></tr>
                  <tr><td>rust-worker</td><td class="c-dim">ghcr.io/app:v2.4</td><td><span class="status-pill">running</span></td><td>6.8% / 112MB</td><td class="c-sky">8080-&gt;8080</td></tr>
                  <tr><td>redis-cache</td><td class="c-dim">redis:7.4-alpine</td><td><span class="status-pill">running</span></td><td>0.4% / 64MB</td><td class="c-sky">127.0.0.1:6379</td></tr>
                </tbody>
              </table>
            </div>

            <div id="pane-db" class="pane">
              <div class="c-amber" style="margin-bottom:8px;">PostgreSQL 16 · 自动复用 SSH 本地隧道 (prod-k8s-01 -&gt; 127.0.0.1:5432)</div>
              <div class="term-line c-sky">SELECT id, service, status, latency_ms FROM health_checks ORDER BY id DESC LIMIT 3;</div>
              <table class="mock-table">
                <thead>
                  <tr><th>id</th><th>service</th><th>status</th><th>latency_ms</th></tr>
                </thead>
                <tbody>
                  <tr><td>10482</td><td>billing-core</td><td><span class="status-pill">healthy</span></td><td>4.2 ms</td></tr>
                  <tr><td>10481</td><td>auth-gateway</td><td><span class="status-pill">healthy</span></td><td>2.8 ms</td></tr>
                  <tr><td>10480</td><td>sync-engine</td><td><span class="status-pill">healthy</span></td><td>6.1 ms</td></tr>
                </tbody>
              </table>
            </div>

            <div id="pane-mcp" class="pane">
              <div class="c-green" style="margin-bottom:8px;">内置 Streamable HTTP MCP Server · http://127.0.0.1:17920/mcp</div>
              <div class="term-line c-dim">• 16 个 AI 运维工具（SSH / SFTP / Docker / DB），绝不向模型暴露原始密码与私钥</div>
              <div class="term-line c-dim">• 8 项细粒度权限实时勾选（只读模式 / 全权限），全链路审计日志</div>
              <div class="term-line" style="margin-top:10px;"><span class="c-green">[AUDIT 12:47:51]</span> <span class="c-sky">docker_list_containers</span> target=prod-k8s-01 <span class="c-green">OK (38ms)</span></div>
              <div class="term-line"><span class="c-green">[AUDIT 12:47:54]</span> <span class="c-sky">db_execute_sql</span> target=db-primary-hk (READ_ONLY) <span class="c-green">OK (14ms)</span></div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Key Metrics -->
    <section class="stats">
      <div class="stat-card">
        <div class="stat-val">~8.4 MB</div>
        <div class="stat-label">极简原生安装镜像，拒绝 Electron 内存焦虑</div>
      </div>
      <div class="stat-card">
        <div class="stat-val">1 条连接</div>
        <div class="stat-label">PTY、SFTP、监控、Docker 与隧道全复用</div>
      </div>
      <div class="stat-card">
        <div class="stat-val">0 Agent</div>
        <div class="stat-label">远端服务器免装任何守护进程，直连即用</div>
      </div>
      <div class="stat-card">
        <div class="stat-val">AES-256</div>
        <div class="stat-label">全量本地信封加密 + Argon2id 启动密码锁</div>
      </div>
    </section>

    <!-- Features Bento -->
    <section id="features">
      <div class="sec-head">
        <div class="sec-eyebrow">Core Capabilities</div>
        <h2 class="sec-title">一个客户端，覆盖 95% 日常服务器运维</h2>
        <p class="sec-desc">核心引擎与 UI 彻底解耦，所有重型 I/O 均由纯 Rust 异步运行时（tokio + russh + sqlx）驱动。</p>
      </div>

      <div class="bento">
        <article class="card">
          <div class="card-icon">⚡</div>
          <h3>极速终端 &amp; 同连接 SFTP</h3>
          <p>WebGL 加速终端配合 Tauri 二进制 Channel 零拷贝推流；底部 SFTP 面板共享同一条 SSH 连接，支持双击在线编辑代码、可视化 chmod 与 tar+gzip 流式打包传输。</p>
          <div class="tag-row"><span class="tag">russh 异步</span><span class="tag">WebGL 渲染</span><span class="tag">打包传输</span></div>
        </article>

        <article class="card">
          <div class="card-icon">📊</div>
          <h3>零 Agent 实时监控栏</h3>
          <p>单次复合采样采集 CPU、内存、Swap、磁盘、Top 进程、多网卡实时速率柱状图、SSH RTT 延迟折线图与 TCP 监听端口状态，无需在服务器安装任何插件。</p>
          <div class="tag-row"><span class="tag">多网卡监控</span><span class="tag">端口视图</span><span class="tag">RTT 延迟</span></div>
        </article>

        <article class="card">
          <div class="card-icon">🐳</div>
          <h3>全屏 Docker 管理工作台</h3>
          <p>支持容器启停/批量操作/实时日志/独立容器终端、Compose YAML 在线编排部署、镜像与网络存储卷管理，以及一键跳转 SFTP 打开挂载目录。</p>
          <div class="tag-row"><span class="tag">Compose 编排</span><span class="tag">实时日志</span><span class="tag">daemon.json</span></div>
        </article>

        <article class="card">
          <div class="card-icon">🗄️</div>
          <h3>数据库管理 + 自动 SSH 隧道</h3>
          <p>原生支持 MySQL 与 PostgreSQL，绑定任意已有 SSH 主机即可自动拉起并复用本地端口转发隧道；内置库表树、SQL 编辑器、分页浏览与 CSV/JSON 一键导出。</p>
          <div class="tag-row"><span class="tag">MySQL</span><span class="tag">PostgreSQL</span><span class="tag">自动隧道</span></div>
        </article>

        <article class="card">
          <div class="card-icon">🤖</div>
          <h3>内置 AI MCP Server</h3>
          <p>为 Claude / Cursor / Antigravity 等 AI 客户端提供本地 Streamable HTTP 接口，共享已连接的 SSH 与数据库会话池，8 项权限实时管控，绝不泄露密码私钥。</p>
          <div class="tag-row"><span class="tag">16 个工具</span><span class="tag">细粒度权限</span><span class="tag">审计日志</span></div>
        </article>

        <article class="card" id="security">
          <div class="card-icon">🔐</div>
          <h3>银行级全量本地加密</h3>
          <p>主机地址、密码、私钥、数据库连接与指纹全部采用 AES-256-GCM（带 AAD）整行加密落盘，支持 Argon2id 启动密码锁、闲置自动锁定与防暴力冷却。</p>
          <div class="tag-row"><span class="tag">DEK + KEK</span><span class="tag">HMAC 盲索引</span><span class="tag">离线可用</span></div>
        </article>
      </div>
    </section>

    <!-- Pricing -->
    <section id="pricing">
      <div class="sec-head">
        <div class="sec-eyebrow">Simple &amp; Honest Pricing</div>
        <h2 class="sec-title">本地全功能永久免费，仅高级云服务收费</h2>
        <p class="sec-desc">桌面端所有本地能力永久免费开放、不阉割、不强制登录；未来云服务上线后基础云功能同样免费，仅对高成本的高级云服务收费。</p>
      </div>

      <div class="pricing">
        <div class="price-card featured">
          <span class="price-badge badge-pro">推荐 · 本地全功能</span>
          <div class="price-title">桌面端完整版</div>
          <div class="price-num">¥0 <span style="font-size:15px;font-weight:500;color:var(--text-muted);">/ 永久免费</span></div>
          <div class="price-sub">所有本地功能全部免费 · 免登录离线永久可用</div>
          <ul class="price-list">
            <li><span class="check">✓</span> 无限主机分组、多标签 SSH 终端 &amp; SFTP 打包传输</li>
            <li><span class="check">✓</span> 左侧零 Agent 实时监控、Systemd &amp; Crontab 管理</li>
            <li><span class="check">✓</span> Docker 完整全屏管理工作台与 Compose 编排</li>
            <li><span class="check">✓</span> 数据库管理（MySQL / PG + 自动 SSH 隧道）</li>
            <li><span class="check">✓</span> 内置 AI MCP Server 与实时审计日志</li>
            <li><span class="check">✓</span> 全量 AES-256-GCM 加密与 Argon2id 启动密码锁</li>
          </ul>
          <a href="#download" class="btn btn-primary" style="width:100%;">免费下载使用</a>
        </div>

        <div class="price-card">
          <span class="price-badge badge-free">云服务上线后免费</span>
          <div class="price-title">基础云服务</div>
          <div class="price-num">¥0 <span style="font-size:15px;font-weight:500;color:var(--text-muted);">/ 免费</span></div>
          <div class="price-sub">即将上线 · 满足个人日常跨设备同步需求</div>
          <ul class="price-list">
            <li><span class="check">✓</span> 包含桌面端全部永久免费本地功能</li>
            <li><span class="check">✓</span> 基础主机与分组配置端到端加密云同步</li>
            <li><span class="check">✓</span> 跨设备加密配置备份与一键恢复</li>
            <li><span class="check">✓</span> 本地主密码派生密钥，云端零明文存储</li>
          </ul>
          <a href="#download" class="btn btn-secondary" style="width:100%;">即将上线</a>
        </div>

        <div class="price-card">
          <span class="price-badge badge-cloud">按需订阅 · 即将上线</span>
          <div class="price-title">高级云服务</div>
          <div class="price-num">按年续费</div>
          <div class="price-sub">仅覆盖云端高带宽与团队协作成本 · 不影响本地功能</div>
          <ul class="price-list">
            <li><span class="check">✓</span> 无限容量全量多设备实时增量云同步</li>
            <li><span class="check">✓</span> 命令历史、路径历史与快捷命令跨端漫游</li>
            <li><span class="check">✓</span> 海外服务器 QUIC / KCP 低延迟加速节点</li>
            <li><span class="check">✓</span> 团队加密资产库与多设备自助管理</li>
          </ul>
          <a href="#download" class="btn btn-secondary" style="width:100%;">敬请期待</a>
        </div>
      </div>
    </section>

    <!-- Download -->
    <section id="download" class="download-box">
      <h2>立即体验 RustShell</h2>
      <p>当前版本 v0.1.0，本地所有功能永久免费开放，免登录打开即用，支持应用内 Ed25519 验签自动更新。</p>
      <div class="dl-grid">
        <div class="dl-card">
          <strong>macOS (Apple Silicon)</strong>
          <span>M1 / M2 / M3 / M4 · 8.9 MB</span>
          <a href="/dl/RustShell_0.1.0_aarch64.dmg" class="btn btn-primary" style="width:100%;margin-top:12px;">下载 ARM64 (.dmg)</a>
        </div>
        <div class="dl-card">
          <strong>macOS (Intel)</strong>
          <span>x86_64 · macOS 12+ · 9.3 MB</span>
          <a href="/dl/RustShell_0.1.0_x64.dmg" class="btn btn-secondary" style="width:100%;margin-top:12px;">下载 Intel (.dmg)</a>
        </div>
        <div class="dl-card">
          <strong>Windows (x64)</strong>
          <span>Windows 10 / 11 · 6.1 MB</span>
          <a href="/dl/RustShell_0.1.0_x64-setup.exe" class="btn btn-primary" style="width:100%;margin-top:12px;">下载安装版 (.exe)</a>
        </div>
      </div>
      <div class="tip-code mono">macOS 公测未公证版本首次打开如提示受损，可执行：xattr -cr /Applications/RustShell.app</div>
    </section>
  </main>

  <footer>
    <div class="container footer-inner">
      <div>© 2026 RustShell. Built with Rust, Tauri 2 &amp; Cloudflare Workers.</div>
      <div class="footer-links">
        <a href="/policy.json" target="_blank">Policy 状态</a>
        <a href="/updates/latest.json" target="_blank">更新清单</a>
        <a href="/health" target="_blank">服务健康</a>
      </div>
    </div>
  </footer>

  <script>
    document.querySelectorAll('.win-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.win-tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        const target = document.getElementById('pane-' + btn.dataset.pane);
        if (target) target.classList.add('active');
      });
    });
  </script>
</body>
</html>`;
