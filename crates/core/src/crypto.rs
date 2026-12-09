use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
pub use zeroize::Zeroizing;

const NONCE_LEN: usize = 12;
const DEK_AAD: &[u8] = b"rustshell-dek-v1";
const DEFAULT_ARGON2_M_COST: u32 = 65_536; // 64 MiB
const DEFAULT_ARGON2_T_COST: u32 = 3;
const DEFAULT_ARGON2_P_COST: u32 = 1;

type HmacSha256 = Hmac<Sha256>;

/// 主数据加密器（持有 32 字节 DEK，Drop 时自动 Zeroize 擦除内存）
#[derive(Clone)]
pub struct Vault {
    raw_key: Zeroizing<[u8; 32]>,
    cipher: Aes256Gcm,
}

impl Vault {
    pub fn from_raw_key(key: &[u8; 32]) -> Result<Self> {
        let cipher =
            Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("invalid AES key: {e}"))?;
        Ok(Self {
            raw_key: Zeroizing::new(*key),
            cipher,
        })
    }

    pub fn raw_key(&self) -> &[u8; 32] {
        &self.raw_key
    }

    /// 兼容旧版：加载或生成 32 字节每机随机密钥文件（Unix 权限 0600）
    pub fn load_or_create_keyfile(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        if path.exists() {
            let bytes = std::fs::read(path)?;
            if bytes.len() == 32 {
                let mut key = Zeroizing::new([0u8; 32]);
                key.copy_from_slice(&bytes);
                return Self::from_raw_key(&key);
            }
        }
        let mut key = Zeroizing::new([0u8; 32]);
        rand::thread_rng().fill_bytes(&mut *key);
        write_secret_file(path, &*key)?;
        Self::from_raw_key(&key)
    }

    /// 兼容旧版固定口令派生（用于历史数据无缝迁移）
    pub fn from_passphrase(passphrase: &str, salt: &[u8]) -> Result<Self> {
        let mut key = Zeroizing::new([0u8; 32]);
        Argon2::default()
            .hash_password_into(passphrase.as_bytes(), salt, &mut *key)
            .map_err(|e| anyhow!("argon2 key derivation failed: {e}"))?;
        Self::from_raw_key(&key)
    }

    /// 无 AAD 加密（兼容旧字段）
    pub fn encrypt(&self, plaintext: &str) -> Result<Vec<u8>> {
        self.encrypt_with_aad(plaintext.as_bytes(), &[])
    }

    /// 无 AAD 解密（兼容旧字段）
    pub fn decrypt(&self, blob: &[u8]) -> Result<String> {
        let bytes = self.decrypt_with_aad(blob, &[])?;
        String::from_utf8(bytes).map_err(|e| anyhow!("invalid utf8: {e}"))
    }

    /// 带关联数据 (AAD) 的 AES-256-GCM 加密，防止密文在不同行/表间被替换
    pub fn encrypt_with_aad(&self, plaintext: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
        let mut nonce_bytes = [0u8; NONCE_LEN];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let mut ciphertext = self
            .cipher
            .encrypt(nonce, Payload { msg: plaintext, aad })
            .map_err(|e| anyhow!("encrypt failed: {e}"))?;
        let mut out = Vec::with_capacity(NONCE_LEN + ciphertext.len());
        out.extend_from_slice(&nonce_bytes);
        out.append(&mut ciphertext);
        Ok(out)
    }

    /// 带关联数据 (AAD) 的 AES-256-GCM 解密
    pub fn decrypt_with_aad(&self, blob: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
        if blob.len() < NONCE_LEN {
            return Err(anyhow!("ciphertext too short"));
        }
        let (nonce_bytes, ciphertext) = blob.split_at(NONCE_LEN);
        let nonce = Nonce::from_slice(nonce_bytes);
        self.cipher
            .decrypt(nonce, Payload { msg: ciphertext, aad })
            .map_err(|e| anyhow!("decrypt failed: {e}"))
    }

    /// 基于 DEK 的确定性 HMAC-SHA256 盲索引（用于 known_hosts / host_groups 主键去重而不暴露明文）
    pub fn blind_index(&self, domain: &str, value: &str) -> String {
        let mut mac = <HmacSha256 as Mac>::new_from_slice(&*self.raw_key)
            .expect("HMAC accepts any key size");
        mac.update(domain.as_bytes());
        mac.update(&[0u8]);
        mac.update(value.as_bytes());
        let bytes = mac.finalize().into_bytes();
        let mut hex = String::with_capacity(bytes.len() * 2);
        for b in bytes {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{b:02x}");
        }
        hex
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VaultMode {
    None,
    Password,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KdfParams {
    pub alg: String,
    pub salt_b64: String,
    pub m_cost: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultMeta {
    pub version: u32,
    pub mode: VaultMode,
    #[serde(default)]
    pub auto_lock_minutes: u32,
    #[serde(default)]
    pub kdf: Option<KdfParams>,
    #[serde(default)]
    pub wrapped_dek_b64: Option<String>,
}

impl Default for VaultMeta {
    fn default() -> Self {
        Self {
            version: 1,
            mode: VaultMode::None,
            auto_lock_minutes: 0,
            kdf: None,
            wrapped_dek_b64: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct VaultStatus {
    pub password_enabled: bool,
    pub unlocked: bool,
    pub auto_lock_minutes: u32,
    pub cooldown_secs: u64,
}

struct FailTracker {
    attempts: u32,
    locked_until: Option<Instant>,
}

/// 管理 DEK 信封、启动密码开关、防暴力破解与安全擦除
pub struct VaultStore {
    data_dir: PathBuf,
    fail_tracker: Mutex<FailTracker>,
}

impl VaultStore {
    pub fn new(data_dir: impl Into<PathBuf>) -> Self {
        Self {
            data_dir: data_dir.into(),
            fail_tracker: Mutex::new(FailTracker {
                attempts: 0,
                locked_until: None,
            }),
        }
    }

    pub fn key_path(&self) -> PathBuf {
        self.data_dir.join("vault.key")
    }

    pub fn meta_path(&self) -> PathBuf {
        self.data_dir.join("vault.meta.json")
    }

    pub fn load_meta(&self) -> Result<VaultMeta> {
        let path = self.meta_path();
        if !path.exists() {
            return Ok(VaultMeta::default());
        }
        let text = std::fs::read_to_string(&path)?;
        let meta: VaultMeta = serde_json::from_str(&text)
            .map_err(|e| anyhow!("解析 vault.meta.json 失败: {e}"))?;
        Ok(meta)
    }

    fn save_meta(&self, meta: &VaultMeta) -> Result<()> {
        let json = serde_json::to_string_pretty(meta)?;
        write_secret_file(&self.meta_path(), json.as_bytes())
    }

    pub fn status(&self, unlocked: bool) -> VaultStatus {
        let meta = self.load_meta().unwrap_or_default();
        let cooldown_secs = {
            let guard = self.fail_tracker.lock().unwrap();
            guard
                .locked_until
                .and_then(|t| t.checked_duration_since(Instant::now()))
                .map(|d| d.as_secs().saturating_add(1))
                .unwrap_or(0)
        };
        VaultStatus {
            password_enabled: meta.mode == VaultMode::Password,
            unlocked,
            auto_lock_minutes: meta.auto_lock_minutes,
            cooldown_secs,
        }
    }

    /// 启动时尝试自动解锁：
    /// - mode == None：加载或创建 vault.key 并返回 Some(Vault)
    /// - mode == Password：返回 None（必须由用户输入启动密码解锁）
    pub fn try_auto_unlock(&self) -> Result<Option<Vault>> {
        let meta = self.load_meta()?;
        match meta.mode {
            VaultMode::None => {
                let vault = Vault::load_or_create_keyfile(self.key_path())?;
                if !self.meta_path().exists() {
                    self.save_meta(&meta)?;
                }
                Ok(Some(vault))
            }
            VaultMode::Password => Ok(None),
        }
    }

    /// 使用启动密码解锁（Argon2id 派生 KEK -> AES-256-GCM 解包 DEK）
    pub fn unlock_with_password(&self, password: &str) -> Result<Vault> {
        {
            let guard = self.fail_tracker.lock().unwrap();
            if let Some(until) = guard.locked_until {
                if let Some(remain) = until.checked_duration_since(Instant::now()) {
                    return Err(anyhow!(
                        "密码错误次数过多，请 {} 秒后再试",
                        remain.as_secs().saturating_add(1)
                    ));
                }
            }
        }

        let meta = self.load_meta()?;
        if meta.mode != VaultMode::Password {
            return Err(anyhow!("当前未开启启动密码"));
        }
        let kdf = meta
            .kdf
            .as_ref()
            .ok_or_else(|| anyhow!("密钥元数据缺少 KDF 参数"))?;
        let wrapped_b64 = meta
            .wrapped_dek_b64
            .as_ref()
            .ok_or_else(|| anyhow!("密钥元数据缺少加密 DEK"))?;

        let salt = B64
            .decode(&kdf.salt_b64)
            .map_err(|e| anyhow!("invalid salt: {e}"))?;
        let wrapped = B64
            .decode(wrapped_b64)
            .map_err(|e| anyhow!("invalid wrapped_dek: {e}"))?;

        let kek = derive_kek(password, &salt, kdf.m_cost, kdf.t_cost, kdf.p_cost)?;
        let kek_vault = Vault::from_raw_key(&kek)?;

        match kek_vault.decrypt_with_aad(&wrapped, DEK_AAD) {
            Ok(dek_vec) if dek_vec.len() == 32 => {
                let mut dek = Zeroizing::new([0u8; 32]);
                dek.copy_from_slice(&dek_vec);
                let mut guard = self.fail_tracker.lock().unwrap();
                guard.attempts = 0;
                guard.locked_until = None;
                Vault::from_raw_key(&dek)
            }
            _ => {
                let mut guard = self.fail_tracker.lock().unwrap();
                guard.attempts += 1;
                if guard.attempts >= 5 {
                    let secs = match guard.attempts {
                        5 => 5,
                        6 => 15,
                        _ => 30,
                    };
                    guard.locked_until = Some(Instant::now() + Duration::from_secs(secs));
                }
                Err(anyhow!("启动密码错误，无法解密本地数据"))
            }
        }
    }

    /// 开启启动密码：用新 KEK 包装当前 DEK，并安全覆写删除磁盘明文 vault.key
    pub fn enable_password(&self, current_vault: &Vault, new_password: &str) -> Result<VaultMeta> {
        validate_password(new_password)?;
        let mut meta = self.load_meta()?;
        let (kdf, wrapped_b64) = wrap_dek(current_vault.raw_key(), new_password)?;
        meta.mode = VaultMode::Password;
        meta.kdf = Some(kdf);
        meta.wrapped_dek_b64 = Some(wrapped_b64);
        self.save_meta(&meta)?;
        secure_remove_file(&self.key_path());
        Ok(meta)
    }

    /// 修改启动密码：校验旧密码 -> 用新 KEK 重新包装同一个 DEK（无需重加密数据库）
    pub fn change_password(&self, old_password: &str, new_password: &str) -> Result<VaultMeta> {
        validate_password(new_password)?;
        let vault = self.unlock_with_password(old_password)?;
        let mut meta = self.load_meta()?;
        let (kdf, wrapped_b64) = wrap_dek(vault.raw_key(), new_password)?;
        meta.mode = VaultMode::Password;
        meta.kdf = Some(kdf);
        meta.wrapped_dek_b64 = Some(wrapped_b64);
        self.save_meta(&meta)?;
        secure_remove_file(&self.key_path());
        Ok(meta)
    }

    /// 关闭启动密码：校验当前密码 -> 将 DEK 写回受限权限 vault.key 并切换为 mode: None
    pub fn disable_password(&self, current_password: &str) -> Result<VaultMeta> {
        let vault = self.unlock_with_password(current_password)?;
        write_secret_file(&self.key_path(), vault.raw_key())?;
        let mut meta = self.load_meta()?;
        meta.mode = VaultMode::None;
        meta.kdf = None;
        meta.wrapped_dek_b64 = None;
        self.save_meta(&meta)?;
        Ok(meta)
    }

    /// 更新闲置自动锁定分钟数（0 表示关闭）
    pub fn set_auto_lock_minutes(&self, minutes: u32) -> Result<VaultMeta> {
        let mut meta = self.load_meta()?;
        meta.auto_lock_minutes = minutes.min(1440);
        self.save_meta(&meta)?;
        Ok(meta)
    }

    /// 忘记密码时彻底清空所有本地数据与密钥，重置为初始状态
    pub fn wipe_all_data(&self) -> Result<()> {
        for name in [
            "vault.key",
            "vault.meta.json",
            "rustshell.db",
            "rustshell.db-wal",
            "rustshell.db-shm",
            "mcp_config.json",
            "mcp_config.enc",
        ] {
            secure_remove_file(&self.data_dir.join(name));
        }
        let mut guard = self.fail_tracker.lock().unwrap();
        guard.attempts = 0;
        guard.locked_until = None;
        Ok(())
    }
}

fn validate_password(password: &str) -> Result<()> {
    if password.chars().count() < 4 {
        return Err(anyhow!("启动密码长度至少需要 4 个字符"));
    }
    Ok(())
}

fn derive_kek(
    password: &str,
    salt: &[u8],
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
) -> Result<Zeroizing<[u8; 32]>> {
    let params = Params::new(m_cost, t_cost, p_cost, Some(32))
        .map_err(|e| anyhow!("invalid argon2 params: {e}"))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut kek = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut *kek)
        .map_err(|e| anyhow!("argon2id derivation failed: {e}"))?;
    Ok(kek)
}

fn wrap_dek(dek: &[u8; 32], password: &str) -> Result<(KdfParams, String)> {
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let kek = derive_kek(
        password,
        &salt,
        DEFAULT_ARGON2_M_COST,
        DEFAULT_ARGON2_T_COST,
        DEFAULT_ARGON2_P_COST,
    )?;
    let kek_vault = Vault::from_raw_key(&kek)?;
    let wrapped = kek_vault.encrypt_with_aad(dek, DEK_AAD)?;
    let kdf = KdfParams {
        alg: "argon2id".to_string(),
        salt_b64: B64.encode(salt),
        m_cost: DEFAULT_ARGON2_M_COST,
        t_cost: DEFAULT_ARGON2_T_COST,
        p_cost: DEFAULT_ARGON2_P_COST,
    };
    Ok((kdf, B64.encode(wrapped)))
}

pub fn set_owner_only_permissions(path: &Path) {
    #[cfg(unix)]
    {
        if path.exists() {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

pub fn write_secret_file(path: &Path, content: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("tmp");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    {
        let mut file = opts.open(&tmp)?;
        file.write_all(content)?;
        let _ = file.sync_all();
    }
    set_owner_only_permissions(&tmp);
    std::fs::rename(&tmp, path)?;
    Ok(())
}

pub fn secure_remove_file(path: &Path) {
    if !path.exists() {
        return;
    }
    if let Ok(meta) = std::fs::metadata(path) {
        let mut remaining = meta.len();
        if remaining > 0 {
            if let Ok(mut file) = std::fs::OpenOptions::new().write(true).open(path) {
                let mut buf = [0u8; 64 * 1024];
                while remaining > 0 {
                    let chunk = (remaining as usize).min(buf.len());
                    rand::thread_rng().fill_bytes(&mut buf[..chunk]);
                    if file.write_all(&buf[..chunk]).is_err() {
                        break;
                    }
                    remaining -= chunk as u64;
                }
                let _ = file.sync_all();
            }
        }
    }
    let _ = std::fs::remove_file(path);
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rustshell-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_envelope_enable_unlock_change_disable() {
        let dir = temp_dir();
        let store = VaultStore::new(&dir);

        // 1. 默认关闭密码：自动解锁并创建 vault.key
        let v1 = store.try_auto_unlock().unwrap().expect("auto unlock");
        assert!(store.key_path().exists());

        let ct = v1.encrypt_with_aad(b"secret-payload", b"row-1").unwrap();
        // AAD 不匹配必须解密失败
        assert!(v1.decrypt_with_aad(&ct, b"row-2").is_err());
        assert_eq!(
            v1.decrypt_with_aad(&ct, b"row-1").unwrap(),
            b"secret-payload"
        );

        // 2. 开启启动密码：vault.key 被删除，无法自动解锁
        store.enable_password(&v1, "MyStrongPass!").unwrap();
        assert!(!store.key_path().exists());
        assert!(store.try_auto_unlock().unwrap().is_none());

        // 3. 错误密码被拒绝，正确密码解出同一个 DEK
        assert!(store.unlock_with_password("wrong-pass").is_err());
        let v2 = store.unlock_with_password("MyStrongPass!").unwrap();
        assert_eq!(v1.raw_key(), v2.raw_key());
        assert_eq!(
            v2.decrypt_with_aad(&ct, b"row-1").unwrap(),
            b"secret-payload"
        );

        // 4. 修改密码不改变 DEK
        store
            .change_password("MyStrongPass!", "NewPass2026!")
            .unwrap();
        assert!(store.unlock_with_password("MyStrongPass!").is_err());
        let v3 = store.unlock_with_password("NewPass2026!").unwrap();
        assert_eq!(v1.raw_key(), v3.raw_key());

        // 5. 关闭启动密码恢复自动解锁
        store.disable_password("NewPass2026!").unwrap();
        assert!(store.key_path().exists());
        let v4 = store.try_auto_unlock().unwrap().expect("auto unlock again");
        assert_eq!(v1.raw_key(), v4.raw_key());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
