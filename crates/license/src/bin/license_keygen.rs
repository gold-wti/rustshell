use std::env;
use std::process;

use finalshell_license::{
    generate_keypair, now_secs, parse_verifying_key, sign_license, sign_policy, verify_license,
    verify_policy, Feature, LicensePayload, PolicyMode, PolicyPayload, SignedPolicy,
};
use uuid::Uuid;

fn usage() {
    eprintln!(
        r#"RustShell 授权签发工具 (license-keygen)

用法:
  1. 生成 Ed25519 公私钥对:
     cargo run -p finalshell-license --bin license-keygen -- init

  2. 签发用户激活码 (Pro 永久买断 / 云服务年费):
     cargo run -p finalshell-license --bin license-keygen -- sign-license \
       --private-key <PRIV_B64> \
       --user <EMAIL_OR_NAME> \
       [--machine-id <RS-XXXX-XXXX-XXXX-XXXX>] \
       [--pro] \
       [--cloud-days <365>]

  3. 签发远程策略文件 (policy.json，一键切换公测/正式收费):
     cargo run -p finalshell-license --bin license-keygen -- sign-policy \
       --private-key <PRIV_B64> \
       --mode <open_beta|commercial> \
       --version <NUMBER> \
       [--beta-days <180>] \
       [--notice <TEXT>] \
       [--purchase-url <URL>]

  4. 校验激活码:
     cargo run -p finalshell-license --bin license-keygen -- verify-license \
       --public-key <PUB_B64> \
       --key <RS1.xxx.yyy>

  5. 校验策略 JSON:
     cargo run -p finalshell-license --bin license-keygen -- verify-policy \
       --public-key <PUB_B64> \
       --json '<SIGNED_POLICY_JSON>'
"#
    );
}

fn get_arg(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a == flag)
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let Some(cmd) = args.first().map(String::as_str) else {
        usage();
        process::exit(1);
    };

    match cmd {
        "init" => {
            let (priv_k, pub_k) = generate_keypair();
            println!("=== Ed25519 密钥对已生成 ===");
            println!("PRIVATE_KEY (绝密，仅保存在你本地或发码服务器，切勿提交到 Git):");
            println!("{priv_k}");
            println!();
            println!("PUBLIC_KEY (配置到 RUSTSHELL_LICENSE_PUBKEY 或 crates/license/src/lib.rs):");
            println!("{pub_k}");
        }
        "sign-license" => {
            let priv_k = get_arg(&args, "--private-key").unwrap_or_else(|| {
                eprintln!("缺少 --private-key");
                process::exit(1);
            });
            let user = get_arg(&args, "--user").unwrap_or_else(|| "pro-user".to_string());
            let machine_id = get_arg(&args, "--machine-id");
            let pro_lifetime = has_flag(&args, "--pro");
            let cloud_days: Option<i64> = get_arg(&args, "--cloud-days")
                .map(|v| v.parse().expect("--cloud-days 必须为整数"));

            let now = now_secs();
            let payload = LicensePayload {
                license_id: format!("lic_{}", Uuid::new_v4().simple()),
                user_label: user,
                issued_at: now,
                machine_id,
                pro_lifetime,
                cloud_expires_at: cloud_days.map(|d| now + d * 86400),
                extra_features: vec![],
            };
            match sign_license(&payload, &priv_k) {
                Ok(key) => println!("{key}"),
                Err(e) => {
                    eprintln!("签发失败: {e}");
                    process::exit(1);
                }
            }
        }
        "sign-policy" => {
            let priv_k = get_arg(&args, "--private-key").unwrap_or_else(|| {
                eprintln!("缺少 --private-key");
                process::exit(1);
            });
            let mode_str = get_arg(&args, "--mode").unwrap_or_else(|| "open_beta".to_string());
            let mode = match mode_str.as_str() {
                "open_beta" => PolicyMode::OpenBeta,
                "commercial" => PolicyMode::Commercial,
                other => {
                    eprintln!("未知 --mode: {other}（仅支持 open_beta / commercial）");
                    process::exit(1);
                }
            };
            let version: u64 = get_arg(&args, "--version")
                .and_then(|v| v.parse().ok())
                .unwrap_or(1);
            let beta_days: i64 = get_arg(&args, "--beta-days")
                .and_then(|v| v.parse().ok())
                .unwrap_or(180);
            let notice = get_arg(&args, "--notice");
            let purchase_url = get_arg(&args, "--purchase-url");

            let now = now_secs();
            let payload = PolicyPayload {
                policy_version: version,
                mode,
                beta_expires_at: if mode == PolicyMode::OpenBeta {
                    now + beta_days * 86400
                } else {
                    0
                },
                pro_features: vec![],
                cloud_features: vec![Feature::CloudSync, Feature::NetworkAccel],
                min_supported_version: None,
                notice,
                purchase_url,
                issued_at: now,
            };
            match sign_policy(&payload, &priv_k) {
                Ok(signed) => println!("{}", serde_json::to_string_pretty(&signed).unwrap()),
                Err(e) => {
                    eprintln!("签发策略失败: {e}");
                    process::exit(1);
                }
            }
        }
        "verify-license" => {
            let pub_k = get_arg(&args, "--public-key").expect("缺少 --public-key");
            let key = get_arg(&args, "--key").expect("缺少 --key");
            let vk = parse_verifying_key(&pub_k).expect("公钥无效");
            match verify_license(&key, &vk, None) {
                Ok(payload) => println!("{}", serde_json::to_string_pretty(&payload).unwrap()),
                Err(e) => {
                    eprintln!("校验失败: {e}");
                    process::exit(1);
                }
            }
        }
        "verify-policy" => {
            let pub_k = get_arg(&args, "--public-key").expect("缺少 --public-key");
            let json = get_arg(&args, "--json").expect("缺少 --json");
            let vk = parse_verifying_key(&pub_k).expect("公钥无效");
            let signed: SignedPolicy = serde_json::from_str(&json).expect("策略 JSON 格式无效");
            match verify_policy(&signed, &vk) {
                Ok(payload) => println!("{}", serde_json::to_string_pretty(&payload).unwrap()),
                Err(e) => {
                    eprintln!("校验失败: {e}");
                    process::exit(1);
                }
            }
        }
        _ => {
            usage();
            process::exit(1);
        }
    }
}
