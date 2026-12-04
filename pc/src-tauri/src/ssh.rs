//! Instance SSH key matching and local exports. Private bytes never cross IPC.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use rsa::pkcs1::DecodeRsaPrivateKey;
use rsa::pkcs8::DecodePrivateKey;
use rsa::traits::PublicKeyParts;
use serde::Serialize;
use ssh_key::{HashAlg, Mpint, PrivateKey, PublicKey};

use crate::types::{ProfileConfig, TaskConfig};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKeyInfo {
    pub public_key_available: bool,
    pub private_key_available: bool,
    pub fingerprints: Vec<String>,
    pub local_public_key_path: Option<String>,
    pub local_private_key_path: Option<String>,
    pub note: String,
}

pub fn configured_paths(config: &TaskConfig, profiles: &[ProfileConfig]) -> Vec<PathBuf> {
    let mut raw = vec![config.ssh_key_file.clone()];
    for profile in profiles {
        raw.push(profile.key_file.clone());
        if let Some(task) = &profile.task { raw.push(task.ssh_key_file.clone()); }
    }
    let mut paths = Vec::new();
    for value in raw {
        if value.trim().is_empty() { continue; }
        let path = oci_request_signer::expand_home(value.trim());
        if !paths.contains(&path) { paths.push(path); }
    }
    paths
}

fn public_keys(authorized: &str) -> Vec<PublicKey> {
    authorized.lines().filter_map(|line| PublicKey::from_openssh(line.trim()).ok()).collect()
}

fn read_key(path: &Path) -> Result<String, String> {
    let metadata = fs::metadata(path).map_err(|e| format!("无法读取密钥文件：{e}"))?;
    if !metadata.is_file() || metadata.len() > 1024 * 1024 {
        return Err("不是有效的 SSH 密钥文件（文件过大或不是普通文件）".into());
    }
    fs::read_to_string(path).map_err(|e| format!("读取 SSH 密钥失败：{e}"))
}

fn private_public_key(pem: &str) -> Result<PublicKey, String> {
    // OpenSSH files carry their public part even when the private part is encrypted.
    if let Ok(key) = PrivateKey::from_openssh(pem) { return Ok(key.public_key().clone()); }
    let rsa = rsa::RsaPrivateKey::from_pkcs8_pem(pem).ok()
        .or_else(|| rsa::RsaPrivateKey::from_pkcs1_pem(pem).ok())
        .ok_or("无法核对私钥格式，支持 OpenSSH 或未加密的 RSA PEM 私钥")?;
    let public = ssh_key::public::RsaPublicKey {
        e: Mpint::from_positive_bytes(&rsa.e().to_bytes_be()).map_err(|_| "RSA 公钥编码失败")?,
        n: Mpint::from_positive_bytes(&rsa.n().to_bytes_be()).map_err(|_| "RSA 公钥编码失败")?,
    };
    Ok(PublicKey::new(public.into(), ""))
}

struct Match {
    public_path: PathBuf,
    private_path: Option<PathBuf>,
}

fn find_match(keys: &[PublicKey], candidates: &[PathBuf]) -> Option<Match> {
    let mut public_only = None;
    for path in candidates {
        let Ok(text) = read_key(path) else { continue; };
        let Ok(public) = PublicKey::from_openssh(text.trim()) else { continue; };
        if !keys.iter().any(|key| key.key_data() == public.key_data()) { continue; }
        let private_path = path.to_str().and_then(|name| name.strip_suffix(".pub")).map(PathBuf::from);
        let verified = private_path.filter(|path| read_key(path).ok()
            .and_then(|pem| private_public_key(&pem).ok())
            .map(|key| key.key_data() == public.key_data()).unwrap_or(false));
        let found = Match { public_path: path.clone(), private_path: verified };
        if found.private_path.is_some() { return Some(found); }
        if public_only.is_none() { public_only = Some(found); }
    }
    public_only
}

pub fn key_info(authorized: &str, candidates: &[PathBuf]) -> SshKeyInfo {
    let keys = public_keys(authorized);
    let matched = find_match(&keys, candidates);
    let has_private = matched.as_ref().and_then(|m| m.private_path.as_ref()).is_some();
    SshKeyInfo {
        public_key_available: !keys.is_empty(),
        private_key_available: has_private,
        fingerprints: keys.iter().map(|key| key.fingerprint(HashAlg::Sha256).to_string()).collect(),
        local_public_key_path: matched.as_ref().map(|m| m.public_path.display().to_string()),
        local_private_key_path: matched.and_then(|m| m.private_path).map(|p| p.display().to_string()),
        note: if keys.is_empty() {
            "实例未返回可解析的创建时 SSH 公钥，无法确认密钥对应关系。".into()
        } else if has_private {
            "已核对本机密钥对与实例创建时公钥匹配。若你在实例内部改过 authorized_keys，仍需自行确认登录权限。".into()
        } else {
            "可下载创建时公钥；未找到匹配的本机私钥。请确认配置中的 SSH 公钥路径和同名私钥文件。Oracle 不保存可供找回的 SSH 私钥。".into()
        },
    }
}

pub fn export_key(authorized: &str, candidates: &[PathBuf], kind: &str, destination: &Path) -> Result<(), String> {
    let keys = public_keys(authorized);
    let contents = match kind {
        "public" if !keys.is_empty() => keys.iter().map(|key| key.to_openssh()
            .map(|key| format!("{key}\n")).map_err(|_| "导出 SSH 公钥失败".to_string()))
            .collect::<Result<Vec<_>, _>>()?.join(""),
        "private" => {
            let found = find_match(&keys, candidates).and_then(|m| m.private_path)
                .ok_or("未找到与实例创建时公钥匹配的本机私钥，无法导出；不会生成新私钥冒充原密钥")?;
            let pem = read_key(&found)?;
            let public = private_public_key(&pem)?;
            if !keys.iter().any(|key| key.key_data() == public.key_data()) {
                return Err("密钥文件发生变化，已停止导出，请刷新详情后重试".into());
            }
            pem
        }
        "public" => return Err("实例没有可导出的创建时公钥".into()),
        _ => return Err("不支持的密钥导出类型".into()),
    };
    // Never overwrite any configured source public/private key during export.
    if let Ok(dest) = destination.canonicalize() {
        for path in candidates {
            let mut sources = vec![path.clone()];
            if let Some(private) = path.to_str().and_then(|p| p.strip_suffix(".pub")) { sources.push(private.into()); }
            if sources.iter().any(|source| source.canonicalize().ok().as_ref() == Some(&dest)) {
                return Err("请选择其他保存位置，不能覆盖本机原始 SSH 密钥".into());
            }
        }
    }
    let parent = destination.parent().filter(|p| p.is_dir()).ok_or("保存目录不存在")?;
    let temp = parent.join(format!(".oci-ssh-export-{:032x}.tmp", rand::random::<u128>()));
    let result = (|| -> Result<(), String> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; options.mode(if kind == "private" { 0o600 } else { 0o644 }); }
        let mut file = options.open(&temp).map_err(|e| format!("无法创建导出文件：{e}"))?;
        file.write_all(contents.as_bytes()).and_then(|_| file.sync_all()).map_err(|e| format!("保存密钥失败：{e}"))?;
        drop(file);
        fs::rename(&temp, destination).map_err(|e| format!("保存密钥失败：{e}"))?;
        Ok(())
    })();
    if result.is_err() { let _ = fs::remove_file(&temp); }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use ssh_key::{Algorithm, LineEnding};

    struct Fixture { dir: PathBuf, public: PathBuf, private: PathBuf, authorized: String }
    impl Fixture {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("oci-ssh-export-{:032x}", rand::random::<u128>()));
            fs::create_dir_all(&dir).unwrap();
            let private = dir.join("id_ed25519");
            let public = dir.join("id_ed25519.pub");
            let key = PrivateKey::random(&mut rand::thread_rng(), Algorithm::Ed25519).unwrap();
            fs::write(&private, key.to_openssh(LineEnding::LF).unwrap().as_bytes()).unwrap();
            fs::write(&public, key.public_key().to_openssh().unwrap()).unwrap();
            let authorized = PublicKey::new(key.public_key().key_data().clone(), "remote comment").to_openssh().unwrap();
            Self { dir, public, private, authorized }
        }
        fn paths(&self) -> Vec<PathBuf> { vec![self.public.clone()] }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.dir); } }

    #[test]
    fn matches_key_material_ignoring_comments_and_keeps_private_bytes_out_of_ipc() {
        let fixture = Fixture::new();
        let info = key_info(&fixture.authorized, &fixture.paths());
        assert!(info.public_key_available && info.private_key_available);
        assert!(info.fingerprints[0].starts_with("SHA256:"));
        let json = serde_json::to_string(&info).unwrap();
        assert!(!json.contains("BEGIN OPENSSH PRIVATE KEY"));
        let out = fixture.dir.join("download.key");
        fs::write(&out, "old file").unwrap();
        export_key(&fixture.authorized, &fixture.paths(), "private", &out).unwrap();
        assert_eq!(fs::read(&out).unwrap(), fs::read(&fixture.private).unwrap());
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&out).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn refuses_an_unrelated_or_replaced_private_key() {
        let fixture = Fixture::new();
        let other = Fixture::new();
        fs::copy(&other.private, &fixture.private).unwrap();
        let info = key_info(&fixture.authorized, &fixture.paths());
        assert!(info.public_key_available && !info.private_key_available);
        let output = fixture.dir.join("wrong.key");
        assert!(export_key(&fixture.authorized, &fixture.paths(), "private", &output).is_err());
        assert!(!output.exists());
        assert!(!key_info(&other.authorized, &fixture.paths()).private_key_available);
    }

    #[test]
    fn public_key_can_be_exported_without_any_local_private_key() {
        let fixture = Fixture::new();
        fs::remove_file(&fixture.private).unwrap();
        assert!(!key_info(&fixture.authorized, &fixture.paths()).private_key_available);
        let output = fixture.dir.join("public-only.pub");
        export_key(&fixture.authorized, &[], "public", &output).unwrap();
        let parsed = PublicKey::from_openssh(fs::read_to_string(output).unwrap().trim()).unwrap();
        assert_eq!(parsed.key_data(), public_keys(&fixture.authorized)[0].key_data());
    }

    #[test]
    fn refuses_to_overwrite_original_public_or_private_keys() {
        let fixture = Fixture::new();
        let original = fs::read(&fixture.private).unwrap();
        for destination in [&fixture.public, &fixture.private] {
            assert!(export_key(&fixture.authorized, &fixture.paths(), "public", destination).is_err());
            assert!(export_key(&fixture.authorized, &fixture.paths(), "private", destination).is_err());
        }
        assert_eq!(fs::read(&fixture.private).unwrap(), original);
    }

    #[test]
    fn unknown_kind_or_missing_remote_key_never_writes_a_file() {
        let fixture = Fixture::new();
        let output = fixture.dir.join("invalid");
        assert!(export_key(&fixture.authorized, &fixture.paths(), "api-private", &output).is_err());
        assert!(export_key("", &fixture.paths(), "private", &output).is_err());
        assert!(export_key("not an SSH key", &fixture.paths(), "public", &output).is_err());
        assert!(!output.exists());
    }

    #[test]
    fn rsa_pem_private_keys_are_checked_against_their_ssh_public_part() {
        use rsa::pkcs1::EncodeRsaPrivateKey;
        let rsa = rsa::RsaPrivateKey::new(&mut rand::thread_rng(), 2048).unwrap();
        let pem = rsa.to_pkcs1_pem(rsa::pkcs8::LineEnding::LF).unwrap();
        let public = private_public_key(&pem).unwrap();
        assert_eq!(public.algorithm(), Algorithm::Rsa { hash: None });
        let fixture = Fixture::new();
        fs::write(&fixture.private, pem.as_bytes()).unwrap();
        let ssh = public.to_openssh().unwrap();
        fs::write(&fixture.public, &ssh).unwrap();
        assert!(key_info(&ssh, &fixture.paths()).private_key_available);
    }

    #[test]
    fn searches_configured_keys_instead_of_guessing_the_first_key() {
        let first = Fixture::new(); let correct = Fixture::new();
        let info = key_info(&correct.authorized, &[first.public.clone(), correct.public.clone()]);
        assert_eq!(info.local_private_key_path, Some(correct.private.display().to_string()));
    }
}
