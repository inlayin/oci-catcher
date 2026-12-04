//! First-run helpers: generate an OCI API key, write `~/.oci/config`, and create
//! an SSH key pair — all locally, without uploading any private material.

use std::fs;
use std::path::{Path, PathBuf};

use md5::{Digest as _, Md5};
use oci_request_signer::{Profile, Signer};
use rsa::pkcs1::DecodeRsaPrivateKey;
use rsa::pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey, LineEnding};
use rsa::RsaPrivateKey;
use serde::{Deserialize, Serialize};
use ssh_key::{Algorithm, PrivateKey};
use tauri::State;

use crate::commands::AppState;
use crate::types::{LogEntry, OciProfileSummary, ProfileConfig};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedOciKey {
    pub public_key: String,
    pub public_key_path: String,
    pub private_key_path: String,
    pub fingerprint: String,
    pub config_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitOciParams {
    #[serde(default = "default_config_path")]
    pub config_path: String,
    pub profile: String,
    pub region: String,
    pub user: String,
    pub tenancy: String,
    #[serde(default)]
    pub fingerprint: String,
    pub private_key_path: String,
    #[serde(default)]
    pub ssh_key_file: String,
}

fn default_config_path() -> String {
    "~/.oci/config".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitOciResult {
    pub profile: OciProfileSummary,
    pub config_path: String,
    pub private_key_path: String,
    pub backup_path: Option<String>,
    pub config: crate::types::TaskConfig,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedSshKey {
    pub public_key: String,
    pub private_key_path: String,
    pub public_key_path: String,
    pub existing: bool,
}

fn expand(path: &str) -> PathBuf {
    oci_request_signer::expand_home(path.trim())
}

fn default_oci_config_path() -> String {
    "~/.oci/config".to_string()
}

fn write_private_file(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录 {} 失败：{e}", parent.display()))?;
    }
    fs::write(path, contents).map_err(|e| format!("写入 {} 失败：{e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn write_public_file(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录 {} 失败：{e}", parent.display()))?;
    }
    fs::write(path, contents).map_err(|e| format!("写入 {} 失败：{e}", path.display()))?;
    Ok(())
}

fn md5_fingerprint(der: &[u8]) -> String {
    let digest = Md5::digest(der);
    digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<Vec<_>>()
        .join(":")
}

pub(crate) fn normalize_fingerprint(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// Fingerprint (MD5 of the DER public key) derived from a private key file.
/// Returns `None` for a passphrase-protected or non-RSA key.
pub(crate) fn fingerprint_from_private_pem(pem: &str) -> Option<String> {
    let key = RsaPrivateKey::from_pkcs8_pem(pem)
        .ok()
        .or_else(|| RsaPrivateKey::from_pkcs1_pem(pem).ok())?;
    let der = key.to_public_key().to_public_key_der().ok()?;
    Some(md5_fingerprint(der.as_bytes()))
}

/// RSA 2048 key pair in PKCS#8 PEM (what the signer and the OCI console expect).
fn generate_rsa_keypair() -> Result<(String, String, String), String> {
    let mut rng = rand::thread_rng();
    let key = RsaPrivateKey::new(&mut rng, 2048)
        .map_err(|e| format!("生成 RSA 密钥失败：{e}"))?;
    let private_pem = key
        .to_pkcs8_pem(LineEnding::LF)
        .map_err(|e| format!("导出私钥失败：{e}"))?
        .to_string();
    let public = key.to_public_key();
    let public_pem = public
        .to_public_key_pem(LineEnding::LF)
        .map_err(|e| format!("导出公钥失败：{e}"))?;
    let der = public
        .to_public_key_der()
        .map_err(|e| format!("编码公钥失败：{e}"))?;
    Ok((private_pem, public_pem, md5_fingerprint(der.as_bytes())))
}

fn safe_profile_file_name(profile: &str) -> String {
    let cleaned: String = profile
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.trim_matches('_').is_empty() {
        "default".to_string()
    } else {
        cleaned
    }
}

#[tauri::command]
pub fn generate_oci_api_key(
    state: State<'_, AppState>,
    config_path: Option<String>,
    profile: Option<String>,
) -> Result<GeneratedOciKey, String> {
    let config_path = config_path
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(default_oci_config_path);
    let profile = profile.unwrap_or_else(|| "DEFAULT".to_string());
    let expanded_config = expand(&config_path);
    let key_dir = expanded_config
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| expand("~/.oci"));

    let (private_pem, public_pem, fingerprint) = generate_rsa_keypair()?;
    let stem = format!("oci_api_key_{}", safe_profile_file_name(&profile));
    let mut key_path = key_dir.join(format!("{stem}.pem"));
    if key_path.exists() {
        key_path = key_dir.join(format!(
            "{stem}_{}.pem",
            chrono::Utc::now().format("%Y%m%d%H%M%S")
        ));
    }
    write_private_file(&key_path, &private_pem)?;
    let public_path = PathBuf::from(format!("{}.pub", key_path.display()));
    write_public_file(&public_path, &format!("{public_pem}\n"))?;
    state.logs.push(LogEntry::new(
        "ok",
        "config",
        format!(
            "已生成 OCI API 密钥 · 私钥 {} · 公钥 {}",
            key_path.display(),
            public_path.display()
        ),
    ));
    Ok(GeneratedOciKey {
        public_key: public_pem,
        public_key_path: public_path.display().to_string(),
        private_key_path: key_path.display().to_string(),
        fingerprint,
        config_path,
    })
}

fn upsert_ini_section(text: &str, name: &str, entries: &[(&str, String)]) -> String {
    let header = format!("[{name}]");
    let lines: Vec<&str> = text.lines().collect();
    let start = lines
        .iter()
        .position(|line| line.trim() == header && !line.trim_start().starts_with('#'));

    let mut block: Vec<String> = vec![header.clone()];
    let mut used = vec![false; entries.len()];
    if let Some(start) = start {
        let end = lines
            .iter()
            .enumerate()
            .skip(start + 1)
            .find(|(_, line)| {
                let trimmed = line.trim();
                trimmed.starts_with('[') && trimmed.ends_with(']')
            })
            .map(|(index, _)| index)
            .unwrap_or(lines.len());
        for line in &lines[start + 1..end] {
            let trimmed = line.trim();
            if let Some((key, _)) = trimmed.split_once('=') {
                if let Some(index) = entries.iter().position(|(entry_key, _)| *entry_key == key.trim()) {
                    used[index] = true;
                    block.push(format!("{}={}", entries[index].0, entries[index].1));
                    continue;
                }
            }
            if !trimmed.is_empty() {
                block.push((*line).to_string());
            }
        }
        for (index, (key, value)) in entries.iter().enumerate() {
            if !used[index] {
                block.push(format!("{key}={value}"));
            }
        }
        let mut out: Vec<String> = lines[..start].iter().map(|s| s.to_string()).collect();
        out.extend(block);
        out.extend(lines[end..].iter().map(|s| s.to_string()));
        let mut result = out.join("\n");
        if !result.ends_with('\n') {
            result.push('\n');
        }
        result
    } else {
        let mut result = text.trim_end().to_string();
        if !result.is_empty() {
            result.push_str("\n\n");
        }
        for (key, value) in entries {
            block.push(format!("{key}={value}"));
        }
        result.push_str(&block.join("\n"));
        result.push('\n');
        result
    }
}

#[tauri::command]
pub fn init_oci_profile(
    state: State<'_, AppState>,
    params: InitOciParams,
) -> Result<InitOciResult, String> {
    if state.task.is_running() {
        return Err("任务运行中，请先停止任务再修改 OCI 凭据".into());
    }
    let profile = params.profile.trim().to_string();
    if profile.is_empty()
        || profile
            .chars()
            .any(|c| matches!(c, '[' | ']' | '\n' | '\r'))
    {
        return Err("Profile 名称不合法".into());
    }
    let region = params.region.trim().to_string();
    if region.is_empty() {
        return Err("请填写主区域".into());
    }
    let user = params.user.trim().to_string();
    let tenancy = params.tenancy.trim().to_string();
    if !user.starts_with("ocid1.user.") {
        return Err("User OCID 应以 ocid1.user. 开头".into());
    }
    if !tenancy.starts_with("ocid1.tenancy.") {
        return Err("Tenancy OCID 应以 ocid1.tenancy. 开头".into());
    }
    let fingerprint = params.fingerprint.trim().to_ascii_lowercase();
    if fingerprint.is_empty() {
        return Err("请填写控制台显示的指纹（或先生成密钥并上传公钥）".into());
    }
    let raw_key_path = params.private_key_path.trim();
    if raw_key_path.is_empty() {
        return Err("请生成或选择 API 私钥文件".into());
    }
    let key_path = expand(raw_key_path);
    if !key_path.is_file() {
        return Err(format!("API 私钥不存在：{}", key_path.display()));
    }
    let pem = fs::read_to_string(&key_path)
        .map_err(|e| format!("读取 API 私钥失败：{e}"))?;
    Signer::from_pem("validation".into(), &pem)
        .map_err(|e| format!("API 私钥不可用：{e}"))?;
    if let Some(derived) = fingerprint_from_private_pem(&pem) {
        if normalize_fingerprint(&derived) != normalize_fingerprint(&fingerprint) {
            return Err(format!(
                "指纹与私钥不匹配，OCI 会返回 401。\n\
                 当前私钥对应指纹：{derived}\n\
                 填写/配置中的指纹：{fingerprint}\n\
                 请确认上传到控制台的是当前私钥对应的公钥；或改用与填写指纹匹配的私钥。"
            ));
        }
    }

    let config_path_raw = if params.config_path.trim().is_empty() {
        default_oci_config_path()
    } else {
        params.config_path.trim().to_string()
    };
    let config_path = expand(&config_path_raw);
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建 OCI 配置目录失败：{e}"))?;
    }

    let backup_path = if config_path.exists() {
        let backup = config_path.with_file_name(format!(
            "{}.bak-{}",
            config_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("config"),
            chrono::Utc::now().format("%Y%m%d%H%M%S")
        ));
        fs::copy(&config_path, &backup)
            .map_err(|e| format!("备份原配置失败：{e}"))?;
        Some(backup.display().to_string())
    } else {
        None
    };

    let existing = fs::read_to_string(&config_path).unwrap_or_default();
    let entries = vec![
        ("user", user.clone()),
        ("fingerprint", fingerprint.clone()),
        ("tenancy", tenancy.clone()),
        ("region", region.clone()),
        ("key_file", key_path.display().to_string()),
    ];
    let merged = upsert_ini_section(&existing, &profile, &entries);
    write_private_file(&config_path, &merged)?;

    // Verify exactly the way the rest of the app will load it.
    let loaded = Profile::load(&config_path, &profile).map_err(|e| format!("{e}"))?;
    Signer::from_profile(&loaded).map_err(|e| format!("{e}"))?;

    let ssh_key_file = if params.ssh_key_file.trim().is_empty() {
        state.store.snapshot().config.ssh_key_file
    } else {
        params.ssh_key_file.trim().to_string()
    };

    let snapshot = state.store.update(|s| {
        s.active_profile = profile.clone();
        s.config.profile = profile.clone();
        s.config.oci_config_path = config_path_raw.clone();
        s.config.region = region.clone();
        s.config.ssh_key_file = ssh_key_file.clone();
        let account_type = s
            .profiles
            .iter()
            .find(|p| p.name == profile)
            .map(|p| p.account_type.clone())
            .unwrap_or_else(|| "always-free".to_string());
        let entry = ProfileConfig {
            name: profile.clone(),
            region: region.clone(),
            account_type,
            config_path: config_path_raw.clone(),
            key_file: ssh_key_file.clone(),
            task: Some(s.config.clone()),
        };
        if let Some(existing) = s.profiles.iter_mut().find(|p| p.name == profile) {
            *existing = entry;
        } else {
            s.profiles.push(entry);
        }
    })?;

    state.task.update_config(snapshot.config.clone());
    state.logs.push(LogEntry::new(
        "ok",
        "config",
        format!(
            "OCI 配置已写入 {} · profile={profile} · region={region}",
            config_path.display()
        ),
    ));

    Ok(InitOciResult {
        profile: OciProfileSummary {
            name: profile,
            region,
            user,
            tenancy,
            key_file: key_path.display().to_string(),
            fingerprint,
            has_passphrase: false,
        },
        config_path: config_path.display().to_string(),
        private_key_path: key_path.display().to_string(),
        backup_path,
        config: snapshot.config,
    })
}

#[tauri::command]
pub fn generate_ssh_key(
    state: State<'_, AppState>,
    path: Option<String>,
    overwrite: Option<bool>,
) -> Result<GeneratedSshKey, String> {
    let raw = path
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| "~/.ssh/id_ed25519".to_string());
    let private_path = expand(&raw);
    let public_path = PathBuf::from(format!("{}.pub", private_path.display()));
    let overwrite = overwrite.unwrap_or(false);

    if private_path.exists() && !overwrite {
        let public_key = fs::read_to_string(&public_path).map_err(|_| {
            format!(
                "{} 已存在但缺少公钥文件；请换一个路径或手动处理",
                private_path.display()
            )
        })?;
        return Ok(GeneratedSshKey {
            public_key: public_key.trim().to_string(),
            private_key_path: private_path.display().to_string(),
            public_key_path: public_path.display().to_string(),
            existing: true,
        });
    }

    let mut rng = rand::thread_rng();
    let key = PrivateKey::random(&mut rng, Algorithm::Ed25519)
        .map_err(|e| format!("生成 SSH 密钥失败：{e}"))?;
    let private_openssh = key
        .to_openssh(LineEnding::LF)
        .map_err(|e| format!("导出 SSH 私钥失败：{e}"))?;
    let public_openssh = key
        .public_key()
        .to_openssh()
        .map_err(|e| format!("导出 SSH 公钥失败：{e}"))?;

    write_private_file(&private_path, &private_openssh)?;
    write_public_file(&public_path, &format!("{public_openssh}\n"))?;
    state.logs.push(LogEntry::new(
        "ok",
        "config",
        format!("已生成 SSH 密钥 · {}", private_path.display()),
    ));

    Ok(GeneratedSshKey {
        public_key: public_openssh,
        private_key_path: private_path.display().to_string(),
        public_key_path: public_path.display().to_string(),
        existing: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = "\
[DEFAULT]
user=ocid1.user.oc1..old
fingerprint=AA:BB
tenancy=ocid1.tenancy.oc1..t
region=eu-amsterdam-1
key_file=/keys/old.pem

[OTHER]
user=ocid1.user.oc1..other
";

    #[test]
    fn merges_a_new_profile_and_keeps_the_rest() {
        let out = upsert_ini_section(
            CONFIG,
            "NEW",
            &[
                ("user", "ocid1.user.oc1..new".into()),
                ("tenancy", "ocid1.tenancy.oc1..new".into()),
                ("region", "ap-chuncheon-1".into()),
            ],
        );
        assert!(out.contains("[NEW]"));
        assert!(out.contains("user=ocid1.user.oc1..new"));
        assert!(out.contains("[OTHER]"));
        assert!(out.contains("user=ocid1.user.oc1..other"));
    }

    #[test]
    fn updates_an_existing_profile_in_place() {
        let out = upsert_ini_section(
            CONFIG,
            "DEFAULT",
            &[("region", "us-phoenix-1".into())],
        );
        assert!(out.contains("region=us-phoenix-1"));
        assert!(!out.contains("region=eu-amsterdam-1"));
        assert!(out.contains("key_file=/keys/old.pem"));
    }

    #[test]
    fn fingerprint_uses_lowercase_oci_format() {
        assert_eq!(md5_fingerprint(b"abc"), "90:01:50:98:3c:d2:4f:b0:d6:96:3f:7d:28:e1:7f:72");
    }

    #[test]
    fn generated_rsa_key_is_accepted_by_the_signer() {
        let (private, public, fingerprint) = generate_rsa_keypair().unwrap();
        assert!(private.contains("BEGIN PRIVATE KEY"));
        assert!(public.contains("BEGIN PUBLIC KEY"));
        assert_eq!(fingerprint.split(':').count(), 16);
        assert!(Signer::from_pem("t/u/f".into(), &private).is_ok());
    }

    #[test]
    fn written_config_loads_with_the_generated_key() {
        let dir = std::env::temp_dir().join(format!(
            "oci-arm-catcher-wizard-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let key_path = dir.join("api_key.pem");
        let (private, _, fingerprint) = generate_rsa_keypair().unwrap();
        write_private_file(&key_path, &private).unwrap();
        let config_text = upsert_ini_section(
            "",
            "TEST",
            &[
                ("user", "ocid1.user.oc1..u".into()),
                ("tenancy", "ocid1.tenancy.oc1..t".into()),
                ("region", "ap-chuncheon-1".into()),
                ("fingerprint", fingerprint.to_ascii_uppercase()),
                ("key_file", key_path.display().to_string()),
            ],
        );
        let config_path = dir.join("config");
        write_private_file(&config_path, &config_text).unwrap();
        let profile = Profile::load(&config_path, "TEST").unwrap();
        assert!(Signer::from_profile(&profile).is_ok());
        // Reproduce a config saved by the old wizard, then verify the actual
        // Authorization header uses OCI's lowercase key identifier.
        let config = crate::types::TaskConfig {
            oci_config_path: config_path.display().to_string(),
            profile: "TEST".into(),
            ..Default::default()
        };
        let loaded = crate::oci::load_profile(&config).unwrap();
        assert_eq!(loaded.fingerprint, fingerprint);
        let signer = Signer::from_profile(&loaded).unwrap();
        let headers = signer.sign(&oci_request_signer::signer::Request {
            method: "get",
            host: "identity.ap-chuncheon-1.oraclecloud.com",
            path_and_query: "/20160918/availabilityDomains",
            date: "Fri, 04 Dec 2026 00:00:00 GMT",
            body: None,
        });
        let auth = &headers.iter().find(|(name, _)| *name == "authorization").unwrap().1;
        assert!(auth.contains(&format!("keyId=\"{}/{}/{}\"", loaded.tenancy, loaded.user, fingerprint)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn fingerprint_matches_openssl() {
        use std::io::Write;
        use std::process::{Command, Stdio};

        if Command::new("openssl").arg("version").output().is_err() {
            return;
        }
        let (_, public, fingerprint) = generate_rsa_keypair().unwrap();
        let mut convert = Command::new("openssl")
            .args(["pkey", "-pubin", "-outform", "DER"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        convert
            .stdin
            .as_mut()
            .unwrap()
            .write_all(public.as_bytes())
            .unwrap();
        let der = convert.wait_with_output().unwrap().stdout;
        let mut md5 = Command::new("openssl")
            .args(["md5", "-c"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        md5.stdin.as_mut().unwrap().write_all(&der).unwrap();
        let output = md5.wait_with_output().unwrap();
        let text = String::from_utf8_lossy(&output.stdout);
        let hex = text
            .split('=')
            .last()
            .unwrap_or("")
            .chars()
            .filter(|c| c.is_ascii_hexdigit())
            .collect::<String>();
        assert_eq!(hex.to_uppercase(), normalize_fingerprint(&fingerprint));
    }

    #[test]
    fn generated_ssh_key_is_valid_openssh() {
        let mut rng = rand::thread_rng();
        let key = PrivateKey::random(&mut rng, Algorithm::Ed25519).unwrap();
        let public = key.public_key().to_openssh().unwrap();
        assert!(public.starts_with("ssh-ed25519 "));
        assert!(key.to_openssh(LineEnding::LF).unwrap().contains("OPENSSH PRIVATE KEY"));
    }
}
