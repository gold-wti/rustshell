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
    pub inode_percent: Option<u8>,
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
    pub cpu_cores: u32,
    pub cpu_percent: f32,
    pub cpu_user_percent: f32,
    pub cpu_sys_percent: f32,
    pub cpu_iowait_percent: f32,
    pub cpu_steal_percent: f32,
    pub mem_used_kb: u64,
    pub mem_cache_kb: u64,
    pub mem_total_kb: u64,
    pub swap_used_kb: u64,
    pub swap_total_kb: u64,
    pub disk_read_bytes_per_sec: u64,
    pub disk_write_bytes_per_sec: u64,
    pub processes: Vec<ProcessStat>,
    pub interfaces: Vec<NetInterfaceStat>,
    pub disks: Vec<DiskStat>,
    pub tcp: TcpSummary,
    pub listening_ports: Vec<ListeningPort>,
    pub rtt_ms: u64,
    pub kex_algorithm: String,
    pub post_quantum: bool,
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
echo "===CORES==="; nproc 2>/dev/null || grep -c '^processor' /proc/cpuinfo 2>/dev/null
echo "===CPU==="; head -n 1 /proc/stat 2>/dev/null
echo "===MEM==="; cat /proc/meminfo 2>/dev/null
echo "===NET==="; cat /proc/net/dev 2>/dev/null
echo "===DISK==="; df -kP 2>/dev/null
echo "===INODE==="; df -iP 2>/dev/null
echo "===DISKIO==="; cat /proc/diskstats 2>/dev/null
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

#[derive(Debug, Clone, Copy)]
struct CpuSample {
    total: u64,
    idle: u64,
    user: u64,
    sys: u64,
    iowait: u64,
    steal: u64,
}

#[derive(Default)]
pub struct MonitorState {
    prev_cpu: Option<CpuSample>,
    prev_net: HashMap<String, (u64, u64)>, // iface -> (rx_bytes, tx_bytes)
    prev_disk_io: Option<(u64, u64)>,      // (read_sectors, write_sectors)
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
        let cpu_cores = sections
            .get("CORES")
            .and_then(|s| s.trim().parse::<u32>().ok())
            .filter(|&c| c > 0)
            .unwrap_or(1);
        let (cpu_percent, cpu_user_percent, cpu_sys_percent, cpu_iowait_percent, cpu_steal_percent) =
            self.parse_cpu(sections.get("CPU").map(|s| s.as_str()).unwrap_or(""));
        let (mem_used_kb, mem_cache_kb, mem_total_kb, swap_used_kb, swap_total_kb) =
            parse_meminfo(sections.get("MEM").map(|s| s.as_str()).unwrap_or(""));
        let interfaces =
            self.parse_net(sections.get("NET").map(|s| s.as_str()).unwrap_or(""), elapsed_secs);
        let inodes = parse_inodes(sections.get("INODE").map(|s| s.as_str()).unwrap_or(""));
        let disks = parse_disks(
            sections.get("DISK").map(|s| s.as_str()).unwrap_or(""),
            &inodes,
        );
        let (disk_read_bytes_per_sec, disk_write_bytes_per_sec) = self.parse_disk_io(
            sections.get("DISKIO").map(|s| s.as_str()).unwrap_or(""),
            elapsed_secs,
        );
        let processes = parse_processes(sections.get("PS").map(|s| s.as_str()).unwrap_or(""));
        let tcp = parse_tcp_summary(sections.get("TCP").map(|s| s.as_str()).unwrap_or(""));
        let listening_ports =
            parse_listening_ports(sections.get("PORTS").map(|s| s.as_str()).unwrap_or(""));

        ServerMetrics {
            uptime_secs,
            load_avg,
            cpu_cores,
            cpu_percent,
            cpu_user_percent,
            cpu_sys_percent,
            cpu_iowait_percent,
            cpu_steal_percent,
            mem_used_kb,
            mem_cache_kb,
            mem_total_kb,
            swap_used_kb,
            swap_total_kb,
            disk_read_bytes_per_sec,
            disk_write_bytes_per_sec,
            processes,
            interfaces,
            disks,
            tcp,
            listening_ports,
            rtt_ms,
            kex_algorithm: String::new(),
            post_quantum: false,
        }
    }

    fn parse_cpu(&mut self, text: &str) -> (f32, f32, f32, f32, f32) {
        let mut parts = text.split_whitespace();
        if parts.next() != Some("cpu") {
            return (0.0, 0.0, 0.0, 0.0, 0.0);
        }
        let nums: Vec<u64> = parts.filter_map(|p| p.parse::<u64>().ok()).collect();
        if nums.len() < 4 {
            return (0.0, 0.0, 0.0, 0.0, 0.0);
        }
        // /proc/stat: user nice system idle iowait irq softirq steal
        let user = nums[0] + nums[1];
        let sys = nums[2] + nums.get(5).copied().unwrap_or(0) + nums.get(6).copied().unwrap_or(0);
        let iowait = nums.get(4).copied().unwrap_or(0);
        let steal = nums.get(7).copied().unwrap_or(0);
        let idle = nums[3] + iowait;
        let total: u64 = nums.iter().sum();

        let cur = CpuSample {
            total,
            idle,
            user,
            sys,
            iowait,
            steal,
        };

        let round1 = |v: f64| ((v.clamp(0.0, 100.0) * 10.0).round() / 10.0) as f32;
        let res = match self.prev_cpu {
            Some(prev) if cur.total > prev.total => {
                let dt = (cur.total - prev.total) as f64;
                let di = cur.idle.saturating_sub(prev.idle) as f64;
                let du = cur.user.saturating_sub(prev.user) as f64;
                let ds = cur.sys.saturating_sub(prev.sys) as f64;
                let dio = cur.iowait.saturating_sub(prev.iowait) as f64;
                let dst = cur.steal.saturating_sub(prev.steal) as f64;
                (
                    round1(((dt - di) / dt) * 100.0),
                    round1((du / dt) * 100.0),
                    round1((ds / dt) * 100.0),
                    round1((dio / dt) * 100.0),
                    round1((dst / dt) * 100.0),
                )
            }
            _ => (0.0, 0.0, 0.0, 0.0, 0.0),
        };
        self.prev_cpu = Some(cur);
        res
    }

    fn parse_disk_io(&mut self, text: &str, elapsed_secs: f64) -> (u64, u64) {
        let mut read_sectors: u64 = 0;
        let mut write_sectors: u64 = 0;

        for line in text.lines() {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 10 {
                continue;
            }
            let dev = cols[2];
            if !is_whole_disk_device(dev) {
                continue;
            }
            // /proc/diskstats: col[5] = sectors read, col[9] = sectors written (512 bytes/sector)
            read_sectors = read_sectors.saturating_add(cols[5].parse::<u64>().unwrap_or(0));
            write_sectors = write_sectors.saturating_add(cols[9].parse::<u64>().unwrap_or(0));
        }

        let rates = match self.prev_disk_io {
            Some((prev_r, prev_w)) => {
                let dr = read_sectors.saturating_sub(prev_r) as f64 * 512.0;
                let dw = write_sectors.saturating_sub(prev_w) as f64 * 512.0;
                ((dr / elapsed_secs) as u64, (dw / elapsed_secs) as u64)
            }
            None => (0, 0),
        };
        self.prev_disk_io = Some((read_sectors, write_sectors));
        rates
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

fn parse_meminfo(text: &str) -> (u64, u64, u64, u64, u64) {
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
    let buffers = values.get("Buffers").copied().unwrap_or(0);
    let cached = values.get("Cached").copied().unwrap_or(0);
    let sreclaimable = values.get("SReclaimable").copied().unwrap_or(0);
    let mem_cache = buffers + cached + sreclaimable;
    let mem_avail = values.get("MemAvailable").copied().unwrap_or_else(|| {
        let free = values.get("MemFree").copied().unwrap_or(0);
        free + buffers + cached
    });
    let mem_used = mem_total.saturating_sub(mem_avail);

    let swap_total = values.get("SwapTotal").copied().unwrap_or(0);
    let swap_free = values.get("SwapFree").copied().unwrap_or(0);
    let swap_used = swap_total.saturating_sub(swap_free);

    (mem_used, mem_cache, mem_total, swap_used, swap_total)
}

fn is_whole_disk_device(dev: &str) -> bool {
    if dev.starts_with("loop") || dev.starts_with("ram") || dev.starts_with("dm-") || dev.starts_with("sr") {
        return false;
    }
    // nvme0n1 (whole disk) vs nvme0n1p1 (partition)
    if dev.starts_with("nvme") {
        return !dev.contains('p');
    }
    // mmcblk0 vs mmcblk0p1
    if dev.starts_with("mmcblk") {
        return !dev.contains('p');
    }
    // sd/vd/xvd/hd whole disks end with an ASCII letter (sda, vda, xvda), partitions end with digits (sda1)
    if dev.starts_with("sd") || dev.starts_with("vd") || dev.starts_with("xvd") || dev.starts_with("hd") {
        return dev.chars().last().map(|c| c.is_ascii_alphabetic()).unwrap_or(false);
    }
    false
}

fn parse_inodes(text: &str) -> HashMap<String, u8> {
    let mut map = HashMap::new();
    for line in text.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 {
            continue;
        }
        let pct_str = cols[4].trim_end_matches('%');
        if let Ok(pct) = pct_str.parse::<u8>() {
            let mount = cols[5..].join(" ");
            map.insert(mount, pct.min(100));
        }
    }
    map
}

fn parse_disks(text: &str, inodes: &HashMap<String, u8>) -> Vec<DiskStat> {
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
        let inode_percent = inodes.get(&mount).copied();
        disks.push(DiskStat {
            mount,
            avail_kb,
            total_kb,
            inode_percent,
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

    #[test]
    fn test_cpu_breakdown_disk_io_and_inodes() {
        let mut st = MonitorState::default();
        let sample1 = "\
===CORES===
4
===CPU===
cpu  100 0 50 800 30 0 0 20 0 0
===MEM===
MemTotal: 4000000 kB
MemAvailable: 2000000 kB
Buffers: 200000 kB
Cached: 800000 kB
SReclaimable: 100000 kB
===DISK===
Filesystem 1024-blocks Used Available Capacity Mounted on
/dev/vda1 40000000 10000000 30000000 25% /
===INODE===
Filesystem Inodes IUsed IFree IUse% Mounted on
/dev/vda1 2000000 240000 1760000 12% /
===DISKIO===
 252 0 vda 10 0 1000 0 10 0 2000 0 0 0 0
 252 1 vda1 10 0 1000 0 10 0 2000 0 0 0 0
";
        let m1 = st.parse_metrics(sample1, 20);
        assert_eq!(m1.cpu_cores, 4);
        assert_eq!(m1.mem_cache_kb, 1_100_000);
        assert_eq!(m1.disks[0].inode_percent, Some(12));

        let sample2 = "\
===CORES===
4
===CPU===
cpu  140 0 70 810 50 0 0 30 0 0
===DISKIO===
 252 0 vda 20 0 3000 0 20 0 6000 0 0 0 0
 252 1 vda1 20 0 3000 0 20 0 6000 0 0 0 0
";
        let m2 = st.parse_metrics(sample2, 20);
        // dt = 40+20+10+20+10 = 100 -> user=40%, sys=20%, iowait=20%, steal=10%, total_busy=70%
        assert_eq!(m2.cpu_user_percent, 40.0);
        assert_eq!(m2.cpu_sys_percent, 20.0);
        assert_eq!(m2.cpu_iowait_percent, 20.0);
        assert_eq!(m2.cpu_steal_percent, 10.0);
        assert_eq!(m2.cpu_percent, 70.0);
        assert!(m2.disk_read_bytes_per_sec > 0);
        assert!(m2.disk_write_bytes_per_sec > 0);
    }
}
