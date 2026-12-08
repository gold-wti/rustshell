use anyhow::{anyhow, Result};
use finalshell_core::TransportMode;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

/// 所有底层传输通道统一抽象（直连 TCP / 代理 / QUIC 加速 / KCP+FEC）
pub trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}

pub type BoxedStream = Box<dyn AsyncStream>;

/// 根据主机传输模式建立底层双向字节流
pub async fn connect_stream(
    mode: &TransportMode,
    host: &str,
    port: u16,
) -> Result<BoxedStream> {
    match mode {
        TransportMode::Direct => {
            let stream = TcpStream::connect((host, port)).await?;
            // 禁用 Nagle 算法，降低 SSH 按键交互延迟
            stream.set_nodelay(true)?;
            Ok(Box::new(stream))
        }
        TransportMode::Proxy => Err(anyhow!("Proxy transport will be implemented in Phase 2")),
        TransportMode::QuicAccel => {
            Err(anyhow!("QUIC overseas acceleration will be implemented in Phase 2"))
        }
        TransportMode::KcpFecAccel => {
            Err(anyhow!("KCP+FEC overseas acceleration will be implemented in Phase 2"))
        }
    }
}
