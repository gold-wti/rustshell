use anyhow::{anyhow, Result};
use serde::Serialize;

use crate::sftp::shell_quote;

#[derive(Debug, Clone, Serialize)]
pub struct DockerContainer {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub ports: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerListResult {
    pub available: bool,
    pub message: Option<String>,
    pub containers: Vec<DockerContainer>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SystemdUnit {
    pub unit: String,
    pub load: String,
    pub active: String,
    pub sub: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SystemdListResult {
    pub available: bool,
    pub message: Option<String>,
    pub units: Vec<SystemdUnit>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CronJob {
    pub line_index: usize,
    pub enabled: bool,
    pub schedule: String,
    pub command: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CrontabResult {
    pub available: bool,
    pub message: Option<String>,
    pub jobs: Vec<CronJob>,
    pub raw: String,
}

pub const DOCKER_LIST_CMD: &str = r#"if ! command -v docker >/dev/null 2>&1; then echo "__NO_DOCKER__"; else docker ps -a --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}'; fi"#;

pub const SYSTEMD_LIST_CMD: &str = r#"if ! command -v systemctl >/dev/null 2>&1; then echo "__NO_SYSTEMD__"; else systemctl list-units --type=service --all --no-pager --no-legend --plain; fi"#;

pub const CRONTAB_LIST_CMD: &str = r#"if ! command -v crontab >/dev/null 2>&1; then echo "__NO_CRONTAB__"; else crontab -l 2>/dev/null || true; fi"#;

pub fn parse_docker_list(raw: &str) -> DockerListResult {
    let trimmed = raw.trim();
    if trimmed == "__NO_DOCKER__" {
        return DockerListResult {
            available: false,
            message: Some("当前服务器未安装 Docker".to_string()),
            containers: Vec::new(),
        };
    }

    let containers = raw
        .lines()
        .filter_map(|line| {
            let line = line.trim_end_matches('\r');
            if line.trim().is_empty() {
                return None;
            }
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() < 5 {
                return None;
            }
            Some(DockerContainer {
                id: cols[0].trim().to_string(),
                name: cols[1].trim().to_string(),
                image: cols[2].trim().to_string(),
                state: cols[3].trim().to_lowercase(),
                status: cols[4].trim().to_string(),
                ports: cols.get(5).copied().unwrap_or("").trim().to_string(),
            })
        })
        .collect();

    DockerListResult {
        available: true,
        message: None,
        containers,
    }
}

pub fn parse_systemd_list(raw: &str) -> SystemdListResult {
    let trimmed = raw.trim();
    if trimmed == "__NO_SYSTEMD__" {
        return SystemdListResult {
            available: false,
            message: Some("当前服务器未启用 Systemd".to_string()),
            units: Vec::new(),
        };
    }

    let units = raw
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() {
                return None;
            }
            let mut parts = line.split_whitespace();
            let unit = parts.next()?.to_string();
            let load = parts.next()?.to_string();
            let active = parts.next()?.to_lowercase();
            let sub = parts.next()?.to_lowercase();
            let description = parts.collect::<Vec<_>>().join(" ");
            Some(SystemdUnit {
                unit,
                load,
                active,
                sub,
                description,
            })
        })
        .collect();

    SystemdListResult {
        available: true,
        message: None,
        units,
    }
}

pub fn build_docker_action_cmd(container_id: &str, action: &str) -> Result<String> {
    let verb = match action {
        "start" | "stop" | "restart" => action,
        _ => return Err(anyhow!("不支持的 Docker 操作: {action}")),
    };
    if container_id.trim().is_empty() {
        return Err(anyhow!("容器 ID 不能为空"));
    }
    Ok(format!("docker {verb} {}", shell_quote(container_id.trim())))
}

pub fn build_systemd_action_cmd(unit: &str, action: &str) -> Result<String> {
    let verb = match action {
        "start" | "stop" | "restart" | "reload" => action,
        _ => return Err(anyhow!("不支持的 Systemd 操作: {action}")),
    };
    if unit.trim().is_empty() {
        return Err(anyhow!("服务名不能为空"));
    }
    Ok(format!("systemctl {verb} {}", shell_quote(unit.trim())))
}

pub fn build_log_stream_cmd(kind: &str, target: &str) -> Result<String> {
    let target = target.trim();
    if target.is_empty() {
        return Err(anyhow!("日志目标不能为空"));
    }
    match kind {
        "docker" => Ok(format!("docker logs -f --tail 200 {}", shell_quote(target))),
        "systemd" => Ok(format!(
            "journalctl -u {} -f -n 200 --no-pager",
            shell_quote(target)
        )),
        _ => Err(anyhow!("不支持的日志类型: {kind}")),
    }
}

pub fn build_docker_exec_cmd(container_id: &str) -> Result<String> {
    let id = container_id.trim();
    if id.is_empty() {
        return Err(anyhow!("容器 ID 不能为空"));
    }
    Ok(format!(
        "docker exec -it {} sh -c 'command -v bash >/dev/null 2>&1 && exec bash || exec sh'",
        shell_quote(id)
    ))
}

fn is_cron_field(token: &str) -> bool {
    !token.is_empty()
        && token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '*' | '/' | ',' | '-'))
}

fn parse_cron_line(text: &str) -> Option<(String, String)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }

    // 支持 @reboot / @hourly / @daily / @weekly / @monthly / @yearly / @annually
    if trimmed.starts_with('@') {
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let sched = parts.next()?.trim();
        let cmd = parts.next()?.trim();
        let valid_special = matches!(
            sched,
            "@reboot"
                | "@yearly"
                | "@annually"
                | "@monthly"
                | "@weekly"
                | "@daily"
                | "@midnight"
                | "@hourly"
        );
        if valid_special && !cmd.is_empty() {
            return Some((sched.to_string(), cmd.to_string()));
        }
        return None;
    }

    // 标准 5 段 cron 表达式: min hour dom mon dow command
    let mut fields = Vec::with_capacity(5);
    let mut rest = trimmed;
    for _ in 0..5 {
        rest = rest.trim_start();
        let end = rest.find(char::is_whitespace)?;
        let field = &rest[..end];
        if !is_cron_field(field) {
            return None;
        }
        fields.push(field);
        rest = &rest[end..];
    }
    let command = rest.trim();
    if command.is_empty() {
        return None;
    }
    Some((fields.join(" "), command.to_string()))
}

pub fn parse_crontab(raw: &str) -> CrontabResult {
    let trimmed = raw.trim();
    if trimmed == "__NO_CRONTAB__" {
        return CrontabResult {
            available: false,
            message: Some("当前服务器未安装 crontab".to_string()),
            jobs: Vec::new(),
            raw: String::new(),
        };
    }

    let mut jobs = Vec::new();
    for (idx, line) in raw.lines().enumerate() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if let Some(commented) = t.strip_prefix('#') {
            if let Some((schedule, command)) = parse_cron_line(commented) {
                jobs.push(CronJob {
                    line_index: idx,
                    enabled: false,
                    schedule,
                    command,
                });
            }
        } else if let Some((schedule, command)) = parse_cron_line(t) {
            jobs.push(CronJob {
                line_index: idx,
                enabled: true,
                schedule,
                command,
            });
        }
    }

    CrontabResult {
        available: true,
        message: None,
        jobs,
        raw: raw.to_string(),
    }
}
