use std::collections::HashMap;
use std::time::Instant;

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct ProcessStat {
    pub rss_kb: u64,
    pub cpu_percent: f32,
    pub command: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetInterfaceStat {
    pub name: String,
    pub rx_bytes_per_sec: u64,
    pub tx_bytes_per_sec: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskStat {
    pub mount: String,
    pub avail_kb: u64,
    pub total_kb: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct TcpSummary {
    pub established: u32,
    pub time_wait: u32,
    pub listen: u32,
    pub close_wait: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListeningPort {
    pub port: u16,
    pub bind: String,
    pub process: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServerMetrics {
    pub uptime_secs: u64,
    pub load_avg: [f32; 3],
    pub cpu_percent: f32,
    pub mem_used_kb: u64,
    pub mem_total_kb: u64,
    pub swap_used_kb: u64,
    pub swap_total_kb: u64,
    pub processes: Vec<ProcessStat>,
    pub interfaces: Vec<NetInterfaceStat>,
    pub disks: Vec<DiskStat>,
    pub tcp: TcpSummary,
    pub listening_ports: Vec<ListeningPort>,
    pub rtt_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SystemInfo {
    pub hostname: String,
    pub os_name: String,
    pub kernel: String,
    pub arch: String,
    pub cpu_model: String,
    pub cpu_cores: u32,
    pub mem_total_kb: u64,
    pub uptime_secs: u64,
}

/// 单次 exec 采集全部 Linux 系统指标，最大程度降低跨国链路 RTT 往返
pub const COLLECT_METRICS_CMD: &str = r#"
echo "===UPTIME==="; cat /proc/uptime 2>/dev/null
echo "===LOAD==="; cat /proc/loadavg 2>/dev/null
echo "===CPU==="; head -n 1 /proc/stat 2>/dev/null
echo "===MEM==="; cat /proc/meminfo 2>/dev/null
echo "===NET==="; cat /proc/net/dev 2>/dev/null
echo "===DISK==="; df -kP 2>/dev/null
echo "===PS==="; ps -eo rss=,pcpu=,comm= --sort=-pcpu 2>/dev/null | head -n 15
echo "===TCP==="; if command -v ss >/dev/null 2>&1; then ss -ant 2>/dev/null | awk 'NR>1{s[$1]++} END{for(k in s) print k, s[k]}'; elif command -v netstat >/dev/null 2>&1; then netstat -ant 2>/dev/null | awk 'NR>2{s[$6]++} END{for(k in s) print k, s[k]}'; fi
echo "===PORTS==="; if command -v ss >/dev/null 2>&1; then ss -tlnp 2>/dev/null | tail -n +2; elif command -v netstat >/dev/null 2>&1; then netstat -tlnp 2>/dev/null | tail -n +3; fi
"#;

pub const COLLECT_SYSINFO_CMD: &str = r#"
echo "===HOST==="; hostname 2>/dev/null
echo "===UNAME==="; uname -sr 2>/dev/null
echo "===ARCH==="; uname -m 2>/dev/null
echo "===OS==="; grep -E '^(PRETTY_NAME|NAME)=' /etc/os-release 2>/dev/null | head -n 1
echo "===CPUMODEL==="; grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2
echo "===CPUCORES==="; nproc 2>/dev/null || grep -c '^processor' /proc/cpuinfo 2>/dev/null
echo "===MEMTOTAL==="; awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null
echo "===UPTIME==="; cat /proc/uptime 2>/dev/null
"#;

#[derive(Default)]
pub struct MonitorState {
    prev_cpu: Option<(u64, u64)>, // (total, idle)
    prev_net: HashMap<String, (u64, u64)>, // iface -> (rx_bytes, tx_bytes)
    prev_ts: Option<Instant>,
}

impl MonitorState {
    pub fn parse_metrics(&mut self, raw: &str, rtt_ms: u64) -> ServerMetrics {
        let sections = split_sections(raw);
        let now = Instant::now();
        let elapsed_secs = self
            .prev_ts
            .map(|t| now.duration_since(t).as_secs_f64().max(0.1))
            .unwrap_or(1.0);
        self.prev_ts = Some(now);

        let uptime_secs = sections
            .get("UPTIME")
            .and_then(|s| s.split_whitespace().next())
            .and_then(|v| v.parse::<f64>().ok())
            .map(|v| v as u64)
            .unwrap_or(0);

        let load_avg = parse_load_avg(sections.get("LOAD").map(|s| s.as_str()).unwrap_or(""));
        let cpu_percent = self.parse_cpu(sections.get("CPU").map(|s| s.as_str()).unwrap_or(""));
        let (mem_used_kb, mem_total_kb, swap_used_kb, swap_total_kb) =
            parse_meminfo(sections.get("MEM").map(|s| s.as_str()).unwrap_or(""));
        let interfaces =
            self.parse_net(sections.get("NET").map(|s| s.as_str()).unwrap_or(""), elapsed_secs);
        let disks = parse_disks(sections.get("DISK").map(|s| s.as_str()).unwrap_or(""));
        let processes = parse_processes(sections.get("PS").map(|s| s.as_str()).unwrap_or(""));
        let tcp = parse_tcp_summary(sections.get("TCP").map(|s| s.as_str()).unwrap_or(""));
        let listening_ports =
            parse_listening_ports(sections.get("PORTS").map(|s| s.as_str()).unwrap_or(""));

        ServerMetrics {
            uptime_secs,
            load_avg,
            cpu_percent,
            mem_used_kb,
            mem_total_kb,
            swap_used_kb,
            swap_total_kb,
            processes,
            interfaces,
            disks,
            tcp,
            listening_ports,
            rtt_ms,
        }
    }

    fn parse_cpu(&mut self, text: &str) -> f32 {
        let mut parts = text.split_whitespace();
        if parts.next() != Some("cpu") {
            return 0.0;
        }
        let nums: Vec<u64> = parts.filter_map(|p| p.parse::<u64>().ok()).collect();
        if nums.len() < 4 {
            return 0.0;
        }
        let idle = nums[3] + nums.get(4).copied().unwrap_or(0);
        let total: u64 = nums.iter().sum();

        let pct = match self.prev_cpu {
            Some((prev_total, prev_idle)) if total > prev_total => {
                let dt = (total - prev_total) as f64;
                let di = idle.saturating_sub(prev_idle) as f64;
                (((dt - di) / dt) * 100.0).clamp(0.0, 100.0) as f32
            }
            _ => 0.0,
        };
        self.prev_cpu = Some((total, idle));
        (pct * 10.0).round() / 10.0
    }

    fn parse_net(&mut self, text: &str, elapsed_secs: f64) -> Vec<NetInterfaceStat> {
        let mut result = Vec::new();
        for line in text.lines().skip(2) {
            let Some((iface_raw, rest)) = line.split_once(':') else {
                continue;
            };
            let name = iface_raw.trim().to_string();
            if name.is_empty() || name == "lo" {
                continue;
            }
            let cols: Vec<u64> = rest
                .split_whitespace()
                .filter_map(|v| v.parse::<u64>().ok())
                .collect();
            if cols.len() < 9 {
                continue;
            }
            let rx_bytes = cols[0];
            let tx_bytes = cols[8];

            let (rx_rate, tx_rate) = match self.prev_net.get(&name) {
                Some(&(prev_rx, prev_tx)) => (
                    (rx_bytes.saturating_sub(prev_rx) as f64 / elapsed_secs) as u64,
                    (tx_bytes.saturating_sub(prev_tx) as f64 / elapsed_secs) as u64,
                ),
                None => (0, 0),
            };
            self.prev_net.insert(name.clone(), (rx_bytes, tx_bytes));

            result.push(NetInterfaceStat {
                name,
                rx_bytes_per_sec: rx_rate,
                tx_bytes_per_sec: tx_rate,
            });
        }
        result
    }
}

pub fn parse_system_info(raw: &str) -> SystemInfo {
    let sections = split_sections(raw);
    let get = |k: &str| {
        sections
            .get(k)
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    };

    let os_raw = get("OS");
    let os_name = os_raw
        .split_once('=')
        .map(|(_, v)| v.trim().trim_matches('"').to_string())
        .unwrap_or_else(|| "Linux".to_string());

    let cpu_cores = get("CPUCORES").parse::<u32>().unwrap_or(1);
    let mem_total_kb = get("MEMTOTAL").parse::<u64>().unwrap_or(0);
    let uptime_secs = get("UPTIME")
        .split_whitespace()
        .next()
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v as u64)
        .unwrap_or(0);

    SystemInfo {
        hostname: get("HOST"),
        os_name,
        kernel: get("UNAME"),
        arch: get("ARCH"),
        cpu_model: get("CPUMODEL"),
        cpu_cores,
        mem_total_kb,
        uptime_secs,
    }
}

fn split_sections(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut current_key: Option<String> = None;
    let mut buf = String::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("===") && trimmed.ends_with("===") && trimmed.len() > 6 {
            if let Some(key) = current_key.take() {
                map.insert(key, std::mem::take(&mut buf));
            }
            current_key = Some(trimmed[3..trimmed.len() - 3].to_string());
        } else if current_key.is_some() {
            buf.push_str(line);
            buf.push('\n');
        }
    }
    if let Some(key) = current_key {
        map.insert(key, buf);
    }
    map
}

fn parse_load_avg(text: &str) -> [f32; 3] {
    let mut nums = text
        .split_whitespace()
        .take(3)
        .filter_map(|v| v.parse::<f32>().ok());
    [
        nums.next().unwrap_or(0.0),
        nums.next().unwrap_or(0.0),
        nums.next().unwrap_or(0.0),
    ]
}

fn parse_meminfo(text: &str) -> (u64, u64, u64, u64) {
    let mut values: HashMap<&str, u64> = HashMap::new();
    for line in text.lines() {
        if let Some((k, rest)) = line.split_once(':') {
            if let Some(val) = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok())
            {
                values.insert(k.trim(), val);
            }
        }
    }
    let mem_total = values.get("MemTotal").copied().unwrap_or(0);
    let mem_avail = values.get("MemAvailable").copied().unwrap_or_else(|| {
        let free = values.get("MemFree").copied().unwrap_or(0);
        let buffers = values.get("Buffers").copied().unwrap_or(0);
        let cached = values.get("Cached").copied().unwrap_or(0);
        free + buffers + cached
    });
    let mem_used = mem_total.saturating_sub(mem_avail);

    let swap_total = values.get("SwapTotal").copied().unwrap_or(0);
    let swap_free = values.get("SwapFree").copied().unwrap_or(0);
    let swap_used = swap_total.saturating_sub(swap_free);

    (mem_used, mem_total, swap_used, swap_total)
}

fn parse_disks(text: &str) -> Vec<DiskStat> {
    let mut disks = Vec::new();
    for line in text.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 {
            continue;
        }
        let total_kb = cols[1].parse::<u64>().unwrap_or(0);
        let avail_kb = cols[3].parse::<u64>().unwrap_or(0);
        let mount = cols[5..].join(" ");
        if total_kb == 0 {
            continue;
        }
        disks.push(DiskStat {
            mount,
            avail_kb,
            total_kb,
        });
    }
    disks
}

fn parse_processes(text: &str) -> Vec<ProcessStat> {
    text.lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let rss_kb = parts.next()?.parse::<u64>().ok()?;
            let cpu_percent = parts.next()?.parse::<f32>().ok()?;
            let command = parts.collect::<Vec<_>>().join(" ");
            if command.is_empty() {
                return None;
            }
            Some(ProcessStat {
                rss_kb,
                cpu_percent,
                command,
            })
        })
        .collect()
}

fn parse_tcp_summary(text: &str) -> TcpSummary {
    let mut summary = TcpSummary::default();
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let Some(state) = parts.next() else { continue };
        let Some(count) = parts.next().and_then(|v| v.parse::<u32>().ok()) else {
            continue;
        };
        match state.to_uppercase().as_str() {
            "ESTAB" | "ESTABLISHED" => summary.established += count,
            "TIME-WAIT" | "TIME_WAIT" => summary.time_wait += count,
            "LISTEN" => summary.listen += count,
            "CLOSE-WAIT" | "CLOSE_WAIT" => summary.close_wait += count,
            _ => {}
        }
    }
    summary
}

fn parse_listening_ports(text: &str) -> Vec<ListeningPort> {
    let mut seen: HashMap<(u16, String), String> = HashMap::new();

    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }

        // ss -tlnp:    LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=...,fd=...))
        // netstat:     tcp    0 0   0.0.0.0:22 0.0.0.0:* LISTEN 1234/sshd
        let (local_addr, process) = if cols[0].eq_ignore_ascii_case("LISTEN") {
            let proc_name = extract_ss_process(line);
            (cols[3], proc_name)
        } else if cols[0].starts_with("tcp") {
            let proc_name = cols
                .get(6)
                .and_then(|s| s.split_once('/').map(|(_, n)| n.to_string()))
                .unwrap_or_else(|| "-".to_string());
            (cols[3], proc_name)
        } else {
            continue;
        };

        let Some((bind_raw, port_str)) = local_addr.rsplit_once(':') else {
            continue;
        };
        let Ok(port) = port_str.parse::<u16>() else {
            continue;
        };

        let bind = match bind_raw.trim_matches(|c| c == '[' || c == ']') {
            "" | "*" | "::" | "0.0.0.0" => "0.0.0.0".to_string(),
            "127.0.0.1" | "::1" | "127.0.0.53%lo" => "127.0.0.1".to_string(),
            other => other.split('%').next().unwrap_or(other).to_string(),
        };

        let entry = seen.entry((port, bind)).or_insert_with(|| "-".to_string());
        if entry == "-" && !process.is_empty() && process != "-" {
            *entry = process;
        }
    }

    let mut list: Vec<ListeningPort> = seen
        .into_iter()
        .map(|((port, bind), process)| ListeningPort {
            port,
            bind,
            process,
        })
        .collect();
    list.sort_by(|a, b| a.port.cmp(&b.port).then_with(|| a.bind.cmp(&b.bind)));
    list
}

fn extract_ss_process(line: &str) -> String {
    if let Some(idx) = line.find("users:((\"") {
        let rest = &line[idx + 9..];
        if let Some(end) = rest.find('"') {
            let name = rest[..end].trim();
            if !name.is_empty() {
                return name.to_string();
            }
        }
    }
    "-".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_tcp_and_listening_ports() {
        let tcp_raw = "ESTAB 42\nTIME-WAIT 11\nLISTEN 8\nCLOSE-WAIT 1\n";
        let tcp = parse_tcp_summary(tcp_raw);
        assert_eq!(tcp.established, 42);
        assert_eq!(tcp.time_wait, 11);
        assert_eq!(tcp.listen, 8);
        assert_eq!(tcp.close_wait, 1);

        let ports_raw = r#"LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=812,fd=3))
LISTEN 0 128 [::]:22 [::]:* users:(("sshd",pid=812,fd=4))
LISTEN 0 511 127.0.0.1:3306 0.0.0.0:* users:(("mysqld",pid=1024,fd=21))
LISTEN 0 511 *:443 *:* users:(("nginx",pid=501,fd=7))"#;
        let ports = parse_listening_ports(ports_raw);
        assert_eq!(ports.len(), 3);
        assert_eq!(ports[0].port, 22);
        assert_eq!(ports[0].process, "sshd");
        assert_eq!(ports[1].port, 443);
        assert_eq!(ports[1].bind, "0.0.0.0");
        assert_eq!(ports[2].port, 3306);
        assert_eq!(ports[2].bind, "127.0.0.1");
    }
}
