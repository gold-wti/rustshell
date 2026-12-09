use std::collections::HashSet;
use std::sync::RwLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const LICENSE_PREFIX: &str = "RS1";
const POLICY_DOMAIN: &[u8] = b"rustshell-policy-v1:";
const LICENSE_DOMAIN: &[u8] = b"rustshell-license-v1:";

/// 生产 Ed25519 公钥（对应私钥保存在本地 `.secrets/license-keys.txt`，已加入 .gitignore，切勿提交到仓库；
/// 如需轮换公钥，可通过编译期环境变量 `RUSTSHELL_LICENSE_PUBKEY` 覆盖或替换此处常量）
const FALLBACK_PUBLIC_KEY_B64: &str = "TZIHWRQnfpNuKy3eb_UI40fxhpACIO3YuHkHDCfE1so";

/// 生产远程签名策略默认 URL（部署在 Cloudflare Workers，可通过 `RUSTSHELL_POLICY_URL` 覆盖）
const DEFAULT_POLICY_URL: &str = "https://rustshell.0800888.xyz/policy.json";

/// 默认内置公测限免截止时间（2027-06-30 23:59:59 UTC）；可通过 `RUSTSHELL_BETA_EXPIRES_AT` 覆盖
const FALLBACK_BETA_EXPIRES_AT: i64 = 1814400000;

/// 远程签名策略 URL；可通过编译期环境变量 `RUSTSHELL_POLICY_URL` 覆盖（设为空字符串可禁用远程拉取）
pub fn configured_policy_url() -> Option<&'static str> {
    let url = option_env!("RUSTSHELL_POLICY_URL").unwrap_or(DEFAULT_POLICY_URL);
    let trimmed = url.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

pub fn configured_public_key_b64() -> &'static str {
    option_env!("RUSTSHELL_LICENSE_PUBKEY")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(FALLBACK_PUBLIC_KEY_B64)
}

fn configured_beta_expires_at() -> i64 {
    option_env!("RUSTSHELL_BETA_EXPIRES_AT")
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(FALLBACK_BETA_EXPIRES_AT)
}

pub fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 细粒度受控功能枚举（基础 SSH / SFTP / 主机管理 / 基础监控 / Systemd / Crontab 永久免费，不在此门禁中）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Feature {
    /// Docker 完整管理工作台与快捷操作
    DockerWorkspace,
    /// 数据库管理（MySQL / PostgreSQL + 自动 SSH 隧道）
    DatabaseManager,
    /// 内置 Streamable HTTP MCP Server
    McpServer,
    /// SFTP 打包传输（tar + gzip 流式上传/下载）
    PackTransfer,
    /// 多设备端到端加密云同步（按年续费）
    CloudSync,
    /// 海外服务器加速节点（按年续费）
    NetworkAccel,
}

impl Feature {
    pub fn display_name(self) -> &'static str {
        match self {
            Feature::DockerWorkspace => "Docker 管理工作台",
            Feature::DatabaseManager => "数据库管理",
            Feature::McpServer => "内置 MCP Server",
            Feature::PackTransfer => "SFTP 打包传输",
            Feature::CloudSync => "多设备加密云同步",
            Feature::NetworkAccel => "海外加速节点",
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Feature::DockerWorkspace => "docker_workspace",
            Feature::DatabaseManager => "db_manager",
            Feature::McpServer => "mcp_server",
            Feature::PackTransfer => "pack_transfer",
            Feature::CloudSync => "cloud_sync",
            Feature::NetworkAccel => "network_accel",
        }
    }

    pub fn all() -> &'static [Feature] {
        &[
            Feature::DockerWorkspace,
            Feature::DatabaseManager,
            Feature::McpServer,
            Feature::PackTransfer,
            Feature::CloudSync,
            Feature::NetworkAccel,
        ]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PolicyMode {
    /// 公测限免模式：beta_expires_at 之前，所有 Pro 功能免费开放
    OpenBeta,
    /// 正式商业模式：Pro 功能需永久买断授权，Cloud 功能需按年续费
    Commercial,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PolicyPayload {
    pub policy_version: u64,
    pub mode: PolicyMode,
    /// 公测限免截止 Unix 秒时间戳（mode == OpenBeta 时生效；0 表示已结束）
    pub beta_expires_at: i64,
    /// 归属 Pro 买断的功能列表
    pub pro_features: Vec<Feature>,
    /// 归属 Cloud 按年订阅的功能列表
    pub cloud_features: Vec<Feature>,
    #[serde(default)]
    pub min_supported_version: Option<String>,
    #[serde(default)]
    pub notice: Option<String>,
    #[serde(default)]
    pub purchase_url: Option<String>,
    pub issued_at: i64,
}

impl PolicyPayload {
    pub fn default_open_beta() -> Self {
        Self {
            policy_version: 0,
            mode: PolicyMode::OpenBeta,
            beta_expires_at: configured_beta_expires_at(),
            // 本地所有功能永久免费；仅高级云服务按年续费
            pro_features: vec![],
            cloud_features: vec![Feature::CloudSync, Feature::NetworkAccel],
            min_supported_version: None,
            notice: Some(
                "本地全部功能永久免费；云服务上线后基础云功能同样免费，仅高级云服务按年续费。"
                    .to_string(),
            ),
            purchase_url: None,
            issued_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedPolicy {
    /// PolicyPayload 的原始 JSON 字符串（直接对该字节串签名，避免序列化键顺序差异）
    pub payload: String,
    /// Base64URL(no-pad) Ed25519 签名
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicensePayload {
    pub license_id: String,
    pub user_label: String,
    pub issued_at: i64,
    /// 绑定的设备指纹；None 表示不限设备（如内部/通用码）
    #[serde(default)]
    pub machine_id: Option<String>,
    /// 高级功能是否永久买断
    pub pro_lifetime: bool,
    /// 云服务按年续费到期 Unix 秒时间戳（None 表示未开通）
    #[serde(default)]
    pub cloud_expires_at: Option<i64>,
    /// 额外单独解锁的功能
    #[serde(default)]
    pub extra_features: Vec<Feature>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeatureTier {
    Free,
    Pro,
    Cloud,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeatureEntitlement {
    pub feature: Feature,
    pub name: String,
    pub tier: FeatureTier,
    pub allowed: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicenseStatus {
    pub machine_id: String,
    pub policy_mode: PolicyMode,
    pub policy_version: u64,
    pub beta_active: bool,
    pub beta_expires_at: i64,
    pub pro_unlocked: bool,
    pub pro_lifetime: bool,
    pub cloud_active: bool,
    pub cloud_expires_at: Option<i64>,
    pub license_id: Option<String>,
    pub user_label: Option<String>,
    pub notice: Option<String>,
    pub purchase_url: Option<String>,
    pub policy_url_configured: bool,
    pub clock_tampered: bool,
    pub features: Vec<FeatureEntitlement>,
}

#[derive(Debug, thiserror::Error)]
pub enum LicenseError {
    #[error("LICENSE_REQUIRED:{feature_code}:该功能（{feature_name}）属于{tier_label}，{hint}")]
    FeatureLocked {
        feature_code: &'static str,
        feature_name: &'static str,
        tier_label: &'static str,
        hint: &'static str,
    },
}

/// 生成新的 Ed25519 密钥对，返回 (private_key_b64, public_key_b64)
pub fn generate_keypair() -> (String, String) {
    let signing = SigningKey::generate(&mut OsRng);
    let verifying = signing.verifying_key();
    (
        URL_SAFE_NO_PAD.encode(signing.to_bytes()),
        URL_SAFE_NO_PAD.encode(verifying.to_bytes()),
    )
}

fn parse_signing_key(priv_b64: &str) -> Result<SigningKey> {
    let bytes = URL_SAFE_NO_PAD
        .decode(priv_b64.trim())
        .map_err(|e| anyhow!("无效私钥 Base64: {e}"))?;
    let arr: [u8; 32] = bytes
        .try_into()
        .map_err(|_| anyhow!("Ed25519 私钥长度必须为 32 字节"))?;
    Ok(SigningKey::from_bytes(&arr))
}

pub fn parse_verifying_key(pub_b64: &str) -> Result<VerifyingKey> {
    let bytes = URL_SAFE_NO_PAD
        .decode(pub_b64.trim())
        .map_err(|e| anyhow!("无效公钥 Base64: {e}"))?;
    let arr: [u8; 32] = bytes
        .try_into()
        .map_err(|_| anyhow!("Ed25519 公钥长度必须为 32 字节"))?;
    VerifyingKey::from_bytes(&arr).map_err(|e| anyhow!("无效 Ed25519 公钥: {e}"))
}

fn domain_message(domain: &[u8], body: &[u8]) -> Vec<u8> {
    let mut msg = Vec::with_capacity(domain.len() + body.len());
    msg.extend_from_slice(domain);
    msg.extend_from_slice(body);
    msg
}

/// 使用私钥签发远程策略（供 CLI / 服务端使用）
pub fn sign_policy(payload: &PolicyPayload, private_key_b64: &str) -> Result<SignedPolicy> {
    let signing = parse_signing_key(private_key_b64)?;
    let payload_json = serde_json::to_string(payload)?;
    let msg = domain_message(POLICY_DOMAIN, payload_json.as_bytes());
    let sig = signing.sign(&msg);
    Ok(SignedPolicy {
        payload: payload_json,
        signature: URL_SAFE_NO_PAD.encode(sig.to_bytes()),
    })
}

/// 校验远程策略签名并反序列化
pub fn verify_policy(signed: &SignedPolicy, public_key: &VerifyingKey) -> Result<PolicyPayload> {
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(signed.signature.trim())
        .map_err(|e| anyhow!("策略签名格式错误: {e}"))?;
    let sig = Signature::from_slice(&sig_bytes).map_err(|e| anyhow!("策略签名长度无效: {e}"))?;
    let msg = domain_message(POLICY_DOMAIN, signed.payload.as_bytes());
    public_key
        .verify(&msg, &sig)
        .map_err(|_| anyhow!("策略签名校验失败"))?;
    let payload: PolicyPayload =
        serde_json::from_str(&signed.payload).map_err(|e| anyhow!("策略内容解析失败: {e}"))?;
    Ok(payload)
}

/// 使用私钥签发离线/在线激活码，格式：`RS1.<base64url(payload)>.<base64url(sig)>`
pub fn sign_license(payload: &LicensePayload, private_key_b64: &str) -> Result<String> {
    let signing = parse_signing_key(private_key_b64)?;
    let payload_json = serde_json::to_vec(payload)?;
    let msg = domain_message(LICENSE_DOMAIN, &payload_json);
    let sig = signing.sign(&msg);
    Ok(format!(
        "{}.{}.{}",
        LICENSE_PREFIX,
        URL_SAFE_NO_PAD.encode(&payload_json),
        URL_SAFE_NO_PAD.encode(sig.to_bytes())
    ))
}

/// 校验激活码签名与设备绑定
pub fn verify_license(
    license_key: &str,
    public_key: &VerifyingKey,
    current_machine_id: Option<&str>,
) -> Result<LicensePayload> {
    let trimmed = license_key.trim();
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() != 3 || parts[0] != LICENSE_PREFIX {
        return Err(anyhow!("激活码格式无效（应以 RS1. 开头）"));
    }
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(parts[1])
        .map_err(|e| anyhow!("激活码载荷解码失败: {e}"))?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(parts[2])
        .map_err(|e| anyhow!("激活码签名解码失败: {e}"))?;
    let sig = Signature::from_slice(&sig_bytes).map_err(|e| anyhow!("激活码签名无效: {e}"))?;
    let msg = domain_message(LICENSE_DOMAIN, &payload_bytes);
    public_key
        .verify(&msg, &sig)
        .map_err(|_| anyhow!("激活码签名校验失败，请确认激活码完整且来源正确"))?;

    let payload: LicensePayload =
        serde_json::from_slice(&payload_bytes).map_err(|e| anyhow!("激活码内容解析失败: {e}"))?;

    if let (Some(bound), Some(cur)) = (payload.machine_id.as_deref(), current_machine_id) {
        if !bound.is_empty() && !bound.eq_ignore_ascii_case(cur) {
            return Err(anyhow!(
                "该激活码已绑定到其他设备，无法在当前设备使用"
            ));
        }
    }
    Ok(payload)
}

/// 计算稳定的跨平台设备指纹（不依赖易变的网卡 MAC），输出 24 位大写可读指纹（如 `RS-XXXX-XXXX-XXXX-XXXX`）
pub fn compute_machine_id(fallback_seed: &str) -> String {
    let raw = machine_uid::get()
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("fallback:{fallback_seed}"));
    let mut hasher = Sha256::new();
    hasher.update(b"rustshell-machine-id-v1:");
    hasher.update(raw.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest[..8].iter().map(|b| format!("{b:02X}")).collect();
    format!(
        "RS-{}-{}-{}-{}",
        &hex[0..4],
        &hex[4..8],
        &hex[8..12],
        &hex[12..16]
    )
}

struct LicenseInner {
    policy: PolicyPayload,
    license: Option<LicensePayload>,
    last_seen_at: i64,
    clock_tampered: bool,
}

/// 运行时授权管理器（线程安全，供 Tauri Command 与 MCP Server 共享）
pub struct LicenseManager {
    public_key: VerifyingKey,
    machine_id: String,
    policy_url: Option<String>,
    inner: RwLock<LicenseInner>,
}

impl LicenseManager {
    pub fn new(
        public_key_b64: &str,
        machine_id: String,
        policy_url: Option<String>,
        cached_policy_json: Option<&str>,
        cached_license_key: Option<&str>,
        persisted_last_seen_at: Option<i64>,
    ) -> Result<Self> {
        let public_key = parse_verifying_key(public_key_b64)?;
        let now = now_secs();
        let prev = persisted_last_seen_at.unwrap_or(0);
        // 允许 1 小时内正常 NTP / 时区微调，超过则判定系统时间回拨并锁定有效时间为 max(now, prev)
        let clock_tampered = prev > 0 && now + 3600 < prev;
        let last_seen_at = now.max(prev);

        let mut policy = PolicyPayload::default_open_beta();
        if let Some(raw_policy) = cached_policy_json {
            if let Ok(signed) = serde_json::from_str::<SignedPolicy>(raw_policy) {
                if let Ok(verified) = verify_policy(&signed, &public_key) {
                    if verified.policy_version >= policy.policy_version {
                        policy = verified;
                    }
                }
            }
        }

        let license = cached_license_key
            .and_then(|k| verify_license(k, &public_key, Some(&machine_id)).ok());

        Ok(Self {
            public_key,
            machine_id,
            policy_url,
            inner: RwLock::new(LicenseInner {
                policy,
                license,
                last_seen_at,
                clock_tampered,
            }),
        })
    }

    pub fn machine_id(&self) -> &str {
        &self.machine_id
    }

    /// 推进单调时钟高水位，返回最新应落盘的 `last_seen_at`
    pub fn touch_clock(&self) -> i64 {
        let now = now_secs();
        let mut guard = self.inner.write().unwrap();
        if guard.last_seen_at > 0 && now + 3600 < guard.last_seen_at {
            guard.clock_tampered = true;
        } else if now > guard.last_seen_at {
            guard.last_seen_at = now;
            guard.clock_tampered = false;
        }
        guard.last_seen_at
    }

    fn effective_now(guard: &LicenseInner) -> i64 {
        now_secs().max(guard.last_seen_at)
    }

    /// 应用一条新的已签名远程策略（防降级：仅接受 `policy_version >= 当前版本`）
    pub fn apply_signed_policy(&self, signed: &SignedPolicy) -> Result<PolicyPayload> {
        let verified = verify_policy(signed, &self.public_key)?;
        let mut guard = self.inner.write().unwrap();
        if verified.policy_version < guard.policy.policy_version {
            return Err(anyhow!(
                "拒绝旧版本策略（当前 v{}，收到 v{}）",
                guard.policy.policy_version,
                verified.policy_version
            ));
        }
        guard.policy = verified.clone();
        Ok(verified)
    }

    /// 从远程 URL 异步拉取签名策略（失败时不影响本地正常运行）
    pub async fn fetch_remote_policy(&self) -> Result<Option<(SignedPolicy, PolicyPayload)>> {
        let Some(url) = self.policy_url.as_deref() else {
            return Ok(None);
        };
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(6))
            .build()?;
        let resp = client.get(url).send().await?.error_for_status()?;
        let signed: SignedPolicy = resp.json().await?;
        let payload = self.apply_signed_policy(&signed)?;
        Ok(Some((signed, payload)))
    }

    /// 激活并加载一条新的激活码
    pub fn activate_license(&self, license_key: &str) -> Result<LicensePayload> {
        let verified = verify_license(license_key, &self.public_key, Some(&self.machine_id))?;
        let mut guard = self.inner.write().unwrap();
        guard.license = Some(verified.clone());
        Ok(verified)
    }

    /// 清除当前激活码
    pub fn clear_license(&self) {
        let mut guard = self.inner.write().unwrap();
        guard.license = None;
    }

    fn evaluate_feature(guard: &LicenseInner, feature: Feature) -> FeatureEntitlement {
        let now = Self::effective_now(guard);
        let is_cloud = guard.policy.cloud_features.contains(&feature);
        let is_pro = guard.policy.pro_features.contains(&feature);

        let extra_unlocked = guard
            .license
            .as_ref()
            .map(|l| l.extra_features.contains(&feature))
            .unwrap_or(false);

        if is_cloud {
            let cloud_ok = guard
                .license
                .as_ref()
                .and_then(|l| l.cloud_expires_at)
                .map(|exp| exp > now)
                .unwrap_or(false);
            let allowed = cloud_ok || extra_unlocked;
            return FeatureEntitlement {
                feature,
                name: feature.display_name().to_string(),
                tier: FeatureTier::Cloud,
                allowed,
                reason: if allowed {
                    "高级云服务有效期内".to_string()
                } else {
                    "高级云服务（即将上线 · 按年续费）".to_string()
                },
            };
        }

        if is_pro {
            let pro_lifetime = guard
                .license
                .as_ref()
                .map(|l| l.pro_lifetime)
                .unwrap_or(false);
            let beta_active = guard.policy.mode == PolicyMode::OpenBeta
                && guard.policy.beta_expires_at > now;

            if pro_lifetime || extra_unlocked {
                return FeatureEntitlement {
                    feature,
                    name: feature.display_name().to_string(),
                    tier: FeatureTier::Pro,
                    allowed: true,
                    reason: "Pro 永久买断已解锁".to_string(),
                };
            }
            if beta_active {
                return FeatureEntitlement {
                    feature,
                    name: feature.display_name().to_string(),
                    tier: FeatureTier::Pro,
                    allowed: true,
                    reason: "公测期间限时免费".to_string(),
                };
            }
            return FeatureEntitlement {
                feature,
                name: feature.display_name().to_string(),
                tier: FeatureTier::Pro,
                allowed: false,
                reason: "需购买 Pro 永久授权解锁".to_string(),
            };
        }

        FeatureEntitlement {
            feature,
            name: feature.display_name().to_string(),
            tier: FeatureTier::Free,
            allowed: true,
            reason: "本地功能永久免费".to_string(),
        }
    }

    /// 强门禁：在业务入口校验某项功能是否可用
    pub fn require(&self, feature: Feature) -> std::result::Result<(), LicenseError> {
        let guard = self.inner.read().unwrap();
        let ent = Self::evaluate_feature(&guard, feature);
        if ent.allowed {
            return Ok(());
        }
        let (tier_label, hint) = match ent.tier {
            FeatureTier::Cloud => ("云服务增值功能", "请开通或续费云服务年费后使用"),
            _ => ("Pro 高级版功能", "请在右上角「授权」中输入 Pro 永久激活码解锁"),
        };
        Err(LicenseError::FeatureLocked {
            feature_code: feature.code(),
            feature_name: feature.display_name(),
            tier_label,
            hint,
        })
    }

    pub fn is_allowed(&self, feature: Feature) -> bool {
        self.require(feature).is_ok()
    }

    /// 返回前端展示所需的完整授权状态快照
    pub fn status(&self) -> LicenseStatus {
        let guard = self.inner.read().unwrap();
        let now = Self::effective_now(&guard);
        let beta_active =
            guard.policy.mode == PolicyMode::OpenBeta && guard.policy.beta_expires_at > now;
        let pro_lifetime = guard
            .license
            .as_ref()
            .map(|l| l.pro_lifetime)
            .unwrap_or(false);
        let cloud_expires_at = guard.license.as_ref().and_then(|l| l.cloud_expires_at);
        let cloud_active = cloud_expires_at.map(|exp| exp > now).unwrap_or(false);

        // 去重保持 Feature::all() 顺序
        let mut seen = HashSet::new();
        let mut features = Vec::new();
        for &f in Feature::all() {
            if seen.insert(f) {
                features.push(Self::evaluate_feature(&guard, f));
            }
        }

        LicenseStatus {
            machine_id: self.machine_id.clone(),
            policy_mode: guard.policy.mode,
            policy_version: guard.policy.policy_version,
            beta_active,
            beta_expires_at: guard.policy.beta_expires_at,
            pro_unlocked: pro_lifetime || beta_active,
            pro_lifetime,
            cloud_active,
            cloud_expires_at,
            license_id: guard.license.as_ref().map(|l| l.license_id.clone()),
            user_label: guard.license.as_ref().map(|l| l.user_label.clone()),
            notice: guard.policy.notice.clone(),
            purchase_url: guard.policy.purchase_url.clone(),
            policy_url_configured: self.policy_url.is_some(),
            clock_tampered: guard.clock_tampered,
            features,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_open_beta_and_remote_commercial_switch() {
        let (priv_k, pub_k) = generate_keypair();
        let machine_id = "RS-1111-2222-3333-4444".to_string();

        // 1. 初始默认公测期：Pro 放行，Cloud 拦截
        let mgr = LicenseManager::new(&pub_k, machine_id.clone(), None, None, None, None).unwrap();
        assert!(mgr.require(Feature::DockerWorkspace).is_ok());
        assert!(mgr.require(Feature::DatabaseManager).is_ok());
        assert!(mgr.require(Feature::McpServer).is_ok());
        assert!(mgr.require(Feature::PackTransfer).is_ok());
        assert!(mgr.require(Feature::CloudSync).is_err());

        // 2. 服务端下发正式收费策略：旧版本立刻切为付费解锁
        let commercial_policy = PolicyPayload {
            policy_version: 2,
            mode: PolicyMode::Commercial,
            beta_expires_at: 0,
            pro_features: vec![
                Feature::DockerWorkspace,
                Feature::DatabaseManager,
                Feature::McpServer,
                Feature::PackTransfer,
            ],
            cloud_features: vec![Feature::CloudSync, Feature::NetworkAccel],
            min_supported_version: None,
            notice: Some("正式版已上线".to_string()),
            purchase_url: Some("https://example.com/buy".to_string()),
            issued_at: now_secs(),
        };
        let signed_policy = sign_policy(&commercial_policy, &priv_k).unwrap();
        mgr.apply_signed_policy(&signed_policy).unwrap();

        assert!(mgr.require(Feature::DockerWorkspace).is_err());
        assert!(mgr.require(Feature::McpServer).is_err());

        // 3. 签发绑定本机的 Pro 永久买断 + Cloud 1 年授权
        let cert = LicensePayload {
            license_id: "lic_test_001".to_string(),
            user_label: "dev@rustshell.app".to_string(),
            issued_at: now_secs(),
            machine_id: Some(machine_id.clone()),
            pro_lifetime: true,
            cloud_expires_at: Some(now_secs() + 86400 * 365),
            extra_features: vec![],
        };
        let key = sign_license(&cert, &priv_k).unwrap();
        mgr.activate_license(&key).unwrap();

        assert!(mgr.require(Feature::DockerWorkspace).is_ok());
        assert!(mgr.require(Feature::CloudSync).is_ok());
        let st = mgr.status();
        assert!(st.pro_lifetime);
        assert!(st.cloud_active);
    }

    #[test]
    fn test_machine_binding_and_tamper_resistance() {
        let (priv_k, pub_k) = generate_keypair();
        let mgr = LicenseManager::new(
            &pub_k,
            "RS-AAAA-BBBB-CCCC-DDDD".to_string(),
            None,
            None,
            None,
            None,
        )
        .unwrap();

        let other_cert = LicensePayload {
            license_id: "lic_other".to_string(),
            user_label: "other@example.com".to_string(),
            issued_at: now_secs(),
            machine_id: Some("RS-9999-9999-9999-9999".to_string()),
            pro_lifetime: true,
            cloud_expires_at: None,
            extra_features: vec![],
        };
        let key = sign_license(&other_cert, &priv_k).unwrap();
        assert!(mgr.activate_license(&key).is_err());

        // 篡改签名失败
        let mut tampered = key.clone();
        tampered.push('A');
        assert!(mgr.activate_license(&tampered).is_err());
    }

    #[test]
    fn test_clock_rollback_cannot_extend_beta() {
        let (priv_k, pub_k) = generate_keypair();
        let future_seen = now_secs() + 86400 * 400; // 假设之前已运行到 400 天后
        let beta_policy = PolicyPayload {
            policy_version: 1,
            mode: PolicyMode::OpenBeta,
            beta_expires_at: now_secs() + 86400 * 30, // 仅比当前多 30 天，但早于 last_seen_at
            pro_features: vec![Feature::DockerWorkspace],
            cloud_features: vec![Feature::CloudSync],
            min_supported_version: None,
            notice: None,
            purchase_url: None,
            issued_at: now_secs(),
        };
        let signed = sign_policy(&beta_policy, &priv_k).unwrap();
        let raw_policy = serde_json::to_string(&signed).unwrap();

        let mgr = LicenseManager::new(
            &pub_k,
            "RS-1234-5678-90AB-CDEF".to_string(),
            None,
            Some(&raw_policy),
            None,
            Some(future_seen),
        )
        .unwrap();

        assert!(mgr.status().clock_tampered);
        assert!(mgr.require(Feature::DockerWorkspace).is_err());
    }
}
