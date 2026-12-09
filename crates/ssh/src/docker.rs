use std::collections::HashMap;

use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::sftp::shell_quote;

#[derive(Debug, Clone, Serialize)]
pub struct DockerContainer {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub ports: String,
    pub ip: String,
    pub compose_project: String,
    pub created: String,
    pub networks: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerListResult {
    pub available: bool,
    pub message: Option<String>,
    pub containers: Vec<DockerContainer>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerContainerStat {
    pub id: String,
    pub name: String,
    pub cpu_perc: String,
    pub mem_usage: String,
    pub mem_perc: String,
    pub net_io: String,
    pub block_io: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerImage {
    pub id: String,
    pub repository: String,
    pub tag: String,
    pub size: String,
    pub created_since: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerComposeProject {
    pub name: String,
    pub status: String,
    pub config_files: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerComposeListResult {
    pub available: bool,
    pub message: Option<String>,
    pub projects: Vec<DockerComposeProject>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerNetwork {
    pub id: String,
    pub name: String,
    pub driver: String,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerVolume {
    pub name: String,
    pub driver: String,
    pub mountpoint: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerDfItem {
    pub kind: String,
    pub total_count: String,
    pub active: String,
    pub size: String,
    pub reclaimable: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerOverview {
    pub version: String,
    pub df: Vec<DockerDfItem>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DockerRunInput {
    pub name: String,
    pub image: String,
    pub restart_policy: String,
    pub ports: Vec<String>,
    pub volumes: Vec<String>,
    pub envs: Vec<String>,
    pub network: String,
    #[serde(default)]
    pub privileged: bool,
    #[serde(default)]
    pub command: String,
}

pub const DOCKER_LIST_CMD: &str = r#"if ! command -v docker >/dev/null 2>&1; then echo "__NO_DOCKER__"; else docker ps -a --format '{{json .}}' || exit 1; echo "__DOCKER_IPS__"; ids=$(docker ps -q); if [ -n "$ids" ]; then docker inspect --format '{{.Id}}	{{range .NetworkSettings.Networks}}{{if .IPAddress}}{{.IPAddress}} {{end}}{{end}}' $ids 2>/dev/null || true; fi; fi"#;

pub const DOCKER_STATS_CMD: &str = r#"docker stats --no-stream --format '{{json .}}'"#;

pub const DOCKER_CONTAINER_PRUNE_CMD: &str = "docker container prune -f";

pub const DOCKER_IMAGES_CMD: &str = r#"docker images --format '{{json .}}'"#;

pub const DOCKER_IMAGE_PRUNE_CMD: &str = "docker image prune -f";

pub const DOCKER_COMPOSE_LIST_CMD: &str = r#"if docker compose version >/dev/null 2>&1; then docker compose ls -a --format json; else echo "__NO_COMPOSE__"; fi"#;

pub const DOCKER_NETWORKS_CMD: &str = r#"docker network ls --format '{{json .}}'"#;

pub const DOCKER_NETWORK_PRUNE_CMD: &str = "docker network prune -f";

pub const DOCKER_VOLUMES_CMD: &str = r#"docker volume ls --format '{{json .}}'"#;

pub const DOCKER_VOLUME_PRUNE_CMD: &str = "docker volume prune -f";

pub const DOCKER_OVERVIEW_CMD: &str = r#"docker version --format '{{.Server.Version}}' 2>/dev/null || true; echo "__DOCKER_DF__"; docker system df --format '{{json .}}' 2>/dev/null || true"#;

fn json_str(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

fn extract_compose_project(labels: &str) -> String {
    for part in labels.split(',') {
        if let Some(val) = part.trim().strip_prefix("com.docker.compose.project=") {
            return val.trim().to_string();
        }
    }
    String::new()
}

pub fn parse_docker_list(raw: &str) -> DockerListResult {
    let trimmed = raw.trim();
    if trimmed == "__NO_DOCKER__" {
        return DockerListResult {
            available: false,
            message: Some("当前服务器未安装 Docker".to_string()),
            containers: Vec::new(),
        };
    }

    let (ps_part, ip_part) = match raw.split_once("__DOCKER_IPS__") {
        Some((a, b)) => (a, b),
        None => (raw, ""),
    };

    // short_id (12 chars) -> first IP
    let mut ip_map: HashMap<String, String> = HashMap::new();
    for line in ip_part.lines() {
        let line = line.trim_end_matches('\r');
        if let Some((full_id, ips)) = line.split_once('\t') {
            let short = full_id.trim().chars().take(12).collect::<String>();
            let ip_list: Vec<&str> = ips.split_whitespace().collect();
            if !short.is_empty() && !ip_list.is_empty() {
                ip_map.insert(short, ip_list.join(", "));
            }
        }
    }

    let mut containers = Vec::new();
    for line in ps_part.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let id = json_str(&v, "ID");
        if id.is_empty() {
            continue;
        }
        let short_id: String = id.chars().take(12).collect();
        let ip = ip_map.get(&short_id).cloned().unwrap_or_default();
        let labels = json_str(&v, "Labels");
        containers.push(DockerContainer {
            id,
            name: json_str(&v, "Names"),
            image: json_str(&v, "Image"),
            state: json_str(&v, "State").to_lowercase(),
            status: json_str(&v, "Status"),
            ports: json_str(&v, "Ports"),
            ip,
            compose_project: extract_compose_project(&labels),
            created: json_str(&v, "RunningFor"),
            networks: json_str(&v, "Networks"),
        });
    }

    DockerListResult {
        available: true,
        message: None,
        containers,
    }
}

pub fn parse_docker_stats(raw: &str) -> Vec<DockerContainerStat> {
    raw.lines()
        .filter_map(|line| {
            let v = serde_json::from_str::<Value>(line.trim()).ok()?;
            let id = json_str(&v, "ID");
            if id.is_empty() {
                return None;
            }
            Some(DockerContainerStat {
                id,
                name: json_str(&v, "Name"),
                cpu_perc: json_str(&v, "CPUPerc"),
                mem_usage: json_str(&v, "MemUsage"),
                mem_perc: json_str(&v, "MemPerc"),
                net_io: json_str(&v, "NetIO"),
                block_io: json_str(&v, "BlockIO"),
            })
        })
        .collect()
}

pub fn parse_docker_images(raw: &str) -> Vec<DockerImage> {
    raw.lines()
        .filter_map(|line| {
            let v = serde_json::from_str::<Value>(line.trim()).ok()?;
            let id = json_str(&v, "ID");
            if id.is_empty() {
                return None;
            }
            Some(DockerImage {
                id,
                repository: json_str(&v, "Repository"),
                tag: json_str(&v, "Tag"),
                size: json_str(&v, "Size"),
                created_since: json_str(&v, "CreatedSince"),
            })
        })
        .collect()
}

pub fn parse_docker_compose_list(raw: &str) -> DockerComposeListResult {
    let trimmed = raw.trim();
    if trimmed == "__NO_COMPOSE__" {
        return DockerComposeListResult {
            available: false,
            message: Some("当前服务器未安装 docker compose 插件".to_string()),
            projects: Vec::new(),
        };
    }
    if trimmed.is_empty() {
        return DockerComposeListResult {
            available: true,
            message: None,
            projects: Vec::new(),
        };
    }

    let mut projects = Vec::new();
    if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(trimmed) {
        for v in items {
            let name = json_str(&v, "Name");
            if !name.is_empty() {
                projects.push(DockerComposeProject {
                    name,
                    status: json_str(&v, "Status"),
                    config_files: json_str(&v, "ConfigFiles"),
                });
            }
        }
    } else {
        // 兼容部分版本按行输出 JSON 对象
        for line in trimmed.lines() {
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                let name = json_str(&v, "Name");
                if !name.is_empty() {
                    projects.push(DockerComposeProject {
                        name,
                        status: json_str(&v, "Status"),
                        config_files: json_str(&v, "ConfigFiles"),
                    });
                }
            }
        }
    }

    DockerComposeListResult {
        available: true,
        message: None,
        projects,
    }
}

pub fn parse_docker_networks(raw: &str) -> Vec<DockerNetwork> {
    raw.lines()
        .filter_map(|line| {
            let v = serde_json::from_str::<Value>(line.trim()).ok()?;
            let id = json_str(&v, "ID");
            if id.is_empty() {
                return None;
            }
            Some(DockerNetwork {
                id,
                name: json_str(&v, "Name"),
                driver: json_str(&v, "Driver"),
                scope: json_str(&v, "Scope"),
            })
        })
        .collect()
}

pub fn parse_docker_volumes(raw: &str) -> Vec<DockerVolume> {
    raw.lines()
        .filter_map(|line| {
            let v = serde_json::from_str::<Value>(line.trim()).ok()?;
            let name = json_str(&v, "Name");
            if name.is_empty() {
                return None;
            }
            Some(DockerVolume {
                name,
                driver: json_str(&v, "Driver"),
                mountpoint: json_str(&v, "Mountpoint"),
            })
        })
        .collect()
}

pub fn parse_docker_overview(raw: &str) -> DockerOverview {
    let (ver_part, df_part) = match raw.split_once("__DOCKER_DF__") {
        Some((a, b)) => (a.trim(), b),
        None => (raw.trim(), ""),
    };
    let df = df_part
        .lines()
        .filter_map(|line| {
            let v = serde_json::from_str::<Value>(line.trim()).ok()?;
            let kind = json_str(&v, "Type");
            if kind.is_empty() {
                return None;
            }
            Some(DockerDfItem {
                kind,
                total_count: json_str(&v, "TotalCount"),
                active: json_str(&v, "Active"),
                size: json_str(&v, "Size"),
                reclaimable: json_str(&v, "Reclaimable"),
            })
        })
        .collect();

    DockerOverview {
        version: ver_part.to_string(),
        df,
    }
}

pub fn build_docker_action_cmd(container_id: &str, action: &str) -> Result<String> {
    build_docker_batch_action_cmd(&[container_id.to_string()], action, false, false)
}

pub fn build_docker_batch_action_cmd(
    ids: &[String],
    action: &str,
    force: bool,
    remove_volumes: bool,
) -> Result<String> {
    let clean_ids: Vec<String> = ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(shell_quote)
        .collect();
    if clean_ids.is_empty() {
        return Err(anyhow!("容器 ID 不能为空"));
    }

    let prefix = match action {
        "start" | "stop" | "restart" | "pause" | "unpause" | "kill" => format!("docker {action}"),
        "rm" => {
            let mut flags = String::new();
            if force {
                flags.push_str(" -f");
            }
            if remove_volumes {
                flags.push_str(" -v");
            }
            format!("docker rm{flags}")
        }
        _ => return Err(anyhow!("不支持的 Docker 操作: {action}")),
    };

    Ok(format!("{prefix} {}", clean_ids.join(" ")))
}

pub fn build_docker_inspect_cmd(container_id: &str) -> Result<String> {
    let id = container_id.trim();
    if id.is_empty() {
        return Err(anyhow!("容器 ID 不能为空"));
    }
    Ok(format!("docker inspect {}", shell_quote(id)))
}

pub fn build_docker_run_cmd(input: &DockerRunInput) -> Result<String> {
    let image = input.image.trim();
    if image.is_empty() {
        return Err(anyhow!("镜像名称不能为空"));
    }
    let mut parts = vec!["docker".to_string(), "run".to_string(), "-d".to_string()];

    let name = input.name.trim();
    if !name.is_empty() {
        parts.push("--name".to_string());
        parts.push(shell_quote(name));
    }

    let restart = input.restart_policy.trim();
    if matches!(restart, "no" | "always" | "unless-stopped" | "on-failure") {
        parts.push("--restart".to_string());
        parts.push(restart.to_string());
    }

    let network = input.network.trim();
    if !network.is_empty() {
        parts.push("--network".to_string());
        parts.push(shell_quote(network));
    }

    if input.privileged {
        parts.push("--privileged".to_string());
    }

    for p in &input.ports {
        let p = p.trim();
        if !p.is_empty() {
            parts.push("-p".to_string());
            parts.push(shell_quote(p));
        }
    }

    for v in &input.volumes {
        let v = v.trim();
        if !v.is_empty() {
            parts.push("-v".to_string());
            parts.push(shell_quote(v));
        }
    }

    for e in &input.envs {
        let e = e.trim();
        if !e.is_empty() {
            parts.push("-e".to_string());
            parts.push(shell_quote(e));
        }
    }

    parts.push(shell_quote(image));

    let cmd_str = input.command.trim();
    if !cmd_str.is_empty() {
        for tok in cmd_str.split_whitespace() {
            parts.push(shell_quote(tok));
        }
    }

    Ok(parts.join(" "))
}

pub fn build_docker_rename_cmd(container_id: &str, new_name: &str) -> Result<String> {
    let id = container_id.trim();
    let name = new_name.trim();
    if id.is_empty() || name.is_empty() {
        return Err(anyhow!("容器 ID 与新名称不能为空"));
    }
    Ok(format!(
        "docker rename {} {}",
        shell_quote(id),
        shell_quote(name)
    ))
}

pub fn build_ensure_dir_cmd(path: &str) -> Result<String> {
    let path = path.trim();
    if path.is_empty() {
        return Err(anyhow!("目录路径不能为空"));
    }
    Ok(format!("mkdir -p {}", shell_quote(path)))
}

pub const DOCKER_RESTART_DAEMON_CMD: &str =
    "systemctl restart docker 2>/dev/null || service docker restart";

pub fn build_docker_pull_cmd(image: &str) -> Result<String> {
    let image = image.trim();
    if image.is_empty() {
        return Err(anyhow!("镜像名称不能为空"));
    }
    Ok(format!("docker pull {}", shell_quote(image)))
}

pub fn build_docker_rmi_cmd(image_id: &str, force: bool) -> Result<String> {
    let id = image_id.trim();
    if id.is_empty() {
        return Err(anyhow!("镜像 ID 不能为空"));
    }
    if force {
        Ok(format!("docker rmi -f {}", shell_quote(id)))
    } else {
        Ok(format!("docker rmi {}", shell_quote(id)))
    }
}

pub fn build_docker_compose_action_cmd(config_file: &str, action: &str) -> Result<String> {
    let cfg = config_file.trim();
    if cfg.is_empty() {
        return Err(anyhow!("编排文件路径不能为空"));
    }
    let sub = match action {
        "up" => "up -d",
        "down" => "down",
        "restart" => "restart",
        "stop" => "stop",
        "start" => "start",
        "pull" => "pull",
        _ => return Err(anyhow!("不支持的 Compose 操作: {action}")),
    };
    Ok(format!("docker compose -f {} {sub}", shell_quote(cfg)))
}

pub fn build_docker_network_create_cmd(name: &str, driver: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(anyhow!("网络名称不能为空"));
    }
    let driver = driver.trim();
    if driver.is_empty() {
        Ok(format!("docker network create {}", shell_quote(name)))
    } else {
        Ok(format!(
            "docker network create --driver {} {}",
            shell_quote(driver),
            shell_quote(name)
        ))
    }
}

pub fn build_docker_network_rm_cmd(id: &str) -> Result<String> {
    let id = id.trim();
    if id.is_empty() {
        return Err(anyhow!("网络 ID 不能为空"));
    }
    Ok(format!("docker network rm {}", shell_quote(id)))
}

pub fn build_docker_volume_create_cmd(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(anyhow!("存储卷名称不能为空"));
    }
    Ok(format!("docker volume create {}", shell_quote(name)))
}

pub fn build_docker_volume_rm_cmd(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(anyhow!("存储卷名称不能为空"));
    }
    Ok(format!("docker volume rm {}", shell_quote(name)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_docker_list_with_ips_and_compose() {
        let raw = r#"{"ID":"a1b2c3d4e5f6","Names":"web","Image":"nginx:alpine","State":"running","Status":"Up 2 hours","Ports":"0.0.0.0:80->80/tcp","Labels":"com.docker.compose.project=demo,foo=bar","RunningFor":"2 hours ago","Networks":"bridge"}
__DOCKER_IPS__
a1b2c3d4e5f6999999	172.18.0.5 "#;
        let res = parse_docker_list(raw);
        assert!(res.available);
        assert_eq!(res.containers.len(), 1);
        let c = &res.containers[0];
        assert_eq!(c.name, "web");
        assert_eq!(c.ip, "172.18.0.5");
        assert_eq!(c.compose_project, "demo");
    }

    #[test]
    fn test_build_docker_run_cmd() {
        let input = DockerRunInput {
            name: "my-nginx".into(),
            image: "nginx:alpine".into(),
            restart_policy: "unless-stopped".into(),
            ports: vec!["8080:80".into()],
            volumes: vec!["/data:/usr/share/nginx/html".into()],
            envs: vec!["TZ=Asia/Shanghai".into()],
            network: "bridge".into(),
            privileged: true,
            command: "nginx -g daemon off;".into(),
        };
        let cmd = build_docker_run_cmd(&input).unwrap();
        assert!(cmd.contains("docker run -d"));
        assert!(cmd.contains("--privileged"));
        assert!(cmd.contains("--restart unless-stopped"));
        assert!(cmd.contains("'nginx:alpine'"));
    }

    #[test]
    fn test_build_batch_and_rename_cmd() {
        let batch = build_docker_batch_action_cmd(
            &["c1".into(), "c2".into()],
            "rm",
            true,
            false,
        )
        .unwrap();
        assert_eq!(batch, "docker rm -f 'c1' 'c2'");

        let ren = build_docker_rename_cmd("c1", "new-web").unwrap();
        assert_eq!(ren, "docker rename 'c1' 'new-web'");
    }
}
