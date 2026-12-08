use anyhow::{anyhow, Result};
use russh_sftp::client::SftpSession;
use serde::Serialize;
use tokio::fs::File as LocalFile;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Debug, Clone, Serialize)]
pub struct SftpFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<u64>,
    pub permissions: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SftpDirListing {
    pub path: String,
    pub entries: Vec<SftpFileEntry>,
}

fn join_remote(base: &str, name: &str) -> String {
    if base == "/" {
        format!("/{name}")
    } else {
        format!("{}/{}", base.trim_end_matches('/'), name)
    }
}

pub async fn list_dir(sftp: &SftpSession, path: &str) -> Result<SftpDirListing> {
    let target = if path.trim().is_empty() || path == "~" {
        "."
    } else {
        path
    };
    let resolved = sftp
        .canonicalize(target)
        .await
        .unwrap_or_else(|_| target.to_string());

    let read_dir = sftp.read_dir(&resolved).await?;
    let mut entries: Vec<SftpFileEntry> = read_dir
        .into_iter()
        .filter_map(|entry| {
            let name = entry.file_name();
            if name == "." || name == ".." {
                return None;
            }
            let meta = entry.metadata();
            let is_dir = entry.file_type().is_dir();
            Some(SftpFileEntry {
                path: join_remote(&resolved, &name),
                name,
                is_dir,
                size: meta.size.unwrap_or(0),
                modified: meta.mtime.map(|t| t as u64),
                permissions: meta.permissions,
            })
        })
        .collect();

    // 文件夹排在前面，同类型按名称排序
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(SftpDirListing {
        path: resolved,
        entries,
    })
}

pub async fn upload_file(
    sftp: &SftpSession,
    local_path: &str,
    remote_path: &str,
) -> Result<u64> {
    let mut local = LocalFile::open(local_path).await?;
    let mut remote = sftp.create(remote_path).await?;
    let bytes = tokio::io::copy(&mut local, &mut remote).await?;
    remote.flush().await?;
    remote.shutdown().await?;
    Ok(bytes)
}

pub async fn download_file(
    sftp: &SftpSession,
    remote_path: &str,
    local_path: &str,
) -> Result<u64> {
    let mut remote = sftp.open(remote_path).await?;
    let mut local = LocalFile::create(local_path).await?;
    let bytes = tokio::io::copy(&mut remote, &mut local).await?;
    local.flush().await?;
    Ok(bytes)
}

pub async fn mkdir(sftp: &SftpSession, path: &str) -> Result<()> {
    sftp.create_dir(path).await?;
    Ok(())
}

pub async fn delete_entry(sftp: &SftpSession, path: &str, is_dir: bool) -> Result<()> {
    if is_dir {
        sftp.remove_dir(path).await?;
    } else {
        sftp.remove_file(path).await?;
    }
    Ok(())
}

pub async fn rename_entry(sftp: &SftpSession, old_path: &str, new_path: &str) -> Result<()> {
    sftp.rename(old_path, new_path).await?;
    Ok(())
}

pub async fn create_empty_file(sftp: &SftpSession, path: &str) -> Result<()> {
    let mut file = sftp.create(path).await?;
    file.shutdown().await?;
    Ok(())
}

/// 读取远程文本文件（限制 2MB，防止误打开超大二进制文件卡死前端）
pub async fn read_text_file(sftp: &SftpSession, path: &str) -> Result<String> {
    let mut remote = sftp.open(path).await?;
    let mut buf = Vec::new();
    let limit = 2 * 1024 * 1024 + 1;
    let mut take = (&mut remote).take(limit as u64);
    take.read_to_end(&mut buf).await?;
    if buf.len() > 2 * 1024 * 1024 {
        return Err(anyhow!("文件超过 2MB，请下载到本地查看"));
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

pub async fn write_text_file(sftp: &SftpSession, path: &str, content: &str) -> Result<()> {
    let mut remote = sftp.create(path).await?;
    remote.write_all(content.as_bytes()).await?;
    remote.flush().await?;
    remote.shutdown().await?;
    Ok(())
}

/// Shell 单引号安全转义
pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
