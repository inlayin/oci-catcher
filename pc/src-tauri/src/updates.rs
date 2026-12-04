use crate::types::UpdateInfo;

const RELEASES: &str = "https://github.com/inlayin/oci-catcher/releases";

fn release_info(current: &str, release: Option<serde_json::Value>) -> Result<UpdateInfo, String> {
    let mut info = UpdateInfo {
        current_version: current.into(), latest_version: None, update_available: false,
        url: Some(RELEASES.into()), notes: None, checked_at: chrono::Utc::now().to_rfc3339(),
    };
    if let Some(value) = release {
        if value["draft"].as_bool() == Some(true) || value["prerelease"].as_bool() == Some(true) {
            return Err("更新接口返回了非正式版本，请前往 Releases 查看".into());
        }
        let tag = value["tag_name"].as_str().ok_or("更新响应缺少版本号")?;
        let latest = semver::Version::parse(tag.trim_start_matches('v')).map_err(|_| "发布版本号格式无效，请前往 Releases 查看")?;
        let installed = semver::Version::parse(current.trim_start_matches('v')).map_err(|_| "当前版本号格式无效")?;
        info.update_available = latest.cmp_precedence(&installed).is_gt();
        info.latest_version = Some(latest.to_string());
        // Construct a repository-bound link instead of trusting a remote URL.
        info.url = Some(format!("{RELEASES}/tag/{}", oci_request_signer::encode(tag)));
        info.notes = value["body"].as_str().map(|s| s.chars().take(2000).collect());
    }
    Ok(info)
}

pub fn check(current: &str) -> Result<UpdateInfo, String> {
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(15))).build().new_agent();
    let response = agent.get("https://api.github.com/repos/inlayin/oci-catcher/releases/latest")
        .header("User-Agent", concat!("oci-catcher/", env!("CARGO_PKG_VERSION")))
        .header("Accept", "application/vnd.github+json").call();
    match response {
        Ok(mut response) => {
            let value = response.body_mut().read_json().map_err(|_| "无法解析更新响应，请稍后重试")?;
            release_info(current, Some(value))
        }
        Err(ureq::Error::StatusCode(404)) => release_info(current, None),
        Err(ureq::Error::StatusCode(403 | 429)) => Err("GitHub 请求受到限制，请稍后重试或直接访问 Releases 下载".into()),
        Err(error) => Err(format!("无法连接 GitHub 检查更新，请检查网络后重试：{error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn release(tag: &str) -> serde_json::Value { serde_json::json!({"tag_name":tag,"body":"更新说明","html_url":"https://untrusted.example"}) }
    #[test]
    fn compares_semantic_versions_and_ignores_build_metadata() {
        for (current, latest, expected) in [("0.4.2","v0.4.3",true),("0.4.2","v0.4.2",false),("0.5.0","v0.4.2",false),("1.0.0-rc.1","v1.0.0",true),("1.0.0+local","v1.0.0+ci",false)] {
            assert_eq!(release_info(current, Some(release(latest))).unwrap().update_available, expected);
        }
    }
    #[test]
    fn empty_repository_is_not_reported_as_up_to_date() {
        let info = release_info("0.4.2",None).unwrap();
        assert!(info.latest_version.is_none()); assert!(!info.update_available);
    }
    #[test]
    fn validates_releases_and_keeps_links_in_our_repository() {
        assert!(release_info("0.4.2",Some(release("bad-tag"))).is_err());
        assert!(release_info("0.4.2",Some(serde_json::json!({"tag_name":"v1.0.0","prerelease":true}))).is_err());
        assert_eq!(release_info("0.4.2",Some(release("v0.4.3"))).unwrap().url.unwrap(),format!("{RELEASES}/tag/v0.4.3"));
    }
}
