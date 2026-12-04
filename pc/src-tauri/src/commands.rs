use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, State};
use tauri_plugin_notification::NotificationExt;

use crate::logs::LogStore;
use crate::oci;
use crate::store::Store;
use crate::task::TaskManager;
use crate::types::*;

pub struct AppState {
    pub store: Arc<Store>,
    pub logs: Arc<LogStore>,
    pub task: Arc<TaskManager>,
    pub instances: Mutex<Vec<InstanceInfo>>,
    pub info: AppInfo,
    /// Whether the tray icon was created successfully; if not, closing quits.
    pub tray_ok: AtomicBool,
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

fn account_type_for(config: &TaskConfig, profiles: &[ProfileConfig]) -> String {
    profiles.iter()
        .find(|p| p.name == config.profile && p.config_path == config.oci_config_path)
        .filter(|p| p.account_type == "payg")
        .map(|_| "payg".to_string())
        .unwrap_or_else(|| "always-free".into())
}

fn account_type_of(state: &AppState, config: &TaskConfig) -> String {
    account_type_for(config, &state.store.snapshot().profiles)
}

#[tauri::command]
pub fn get_app_info(state: State<'_, AppState>) -> AppInfo {
    state.info.clone()
}

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> TaskConfig {
    state.store.snapshot().config
}

fn validate_config(config: &TaskConfig) -> Result<(), String> {
    if config.availability_domains.is_empty() {
        return Err("请至少选择一个可用域".into());
    }
    for (label, value, prefix) in [
        ("Compartment ID", &config.compartment_id, "ocid1.compartment."),
        ("子网 ID", &config.subnet_id, "ocid1.subnet."),
        ("镜像 ID", &config.image_id, "ocid1.image."),
    ] {
        if value.trim().is_empty() {
            return Err(format!("{label} 不能为空"));
        }
        if !value.starts_with("ocid1.") {
            return Err(format!("{label} 必须是 OCID（以 ocid1. 开头）"));
        }
        if !value.starts_with(prefix) && !value.starts_with("ocid1.tenancy.") {
            return Err(format!("{label} 格式不正确"));
        }
    }
    if config.ocpus < 1.0 || config.ocpus > 4.0 {
        return Err("OCPU 必须在 1 到 4 之间".into());
    }
    if config.memory_gb < 1.0 || config.memory_gb > 24.0 {
        return Err("内存必须在 1 到 24 GB 之间".into());
    }
    if config.retry_interval_sec < 30 {
        return Err("重试间隔不能小于 30 秒".into());
    }
    Ok(())
}

#[tauri::command]
pub fn save_config(state: State<'_, AppState>, config: TaskConfig) -> Result<TaskConfig, String> {
    validate_config(&config)?;
    let config_clone = config.clone();
    let snapshot = state.store.update(move |s| {
        s.config = config_clone.clone();
        let active = s.active_profile.clone();
        if let Some(profile) = s.profiles.iter_mut().find(|p| p.name == active) {
            profile.task = Some(config_clone.clone());
        }
    })?;
    state.task.update_config(snapshot.config.clone());
    state.logs.push(LogEntry::new(
        "info",
        "config",
        "配置已保存",
    ));
    Ok(snapshot.config)
}

#[tauri::command]
pub async fn check_connection(
    state: State<'_, AppState>,
    config: Option<TaskConfig>,
) -> Result<ConnectionInfo, String> {
    let cfg = config.unwrap_or_else(|| state.store.snapshot().config);
    let logs = state.logs.clone();
    let result = blocking(move || oci::check_connection(&cfg)).await;
    match &result {
        Ok(info) => logs.push(LogEntry::new(
            "ok",
            "oci",
            format!("连接校验成功 · {} · {}", info.region, info.tenancy),
        )),
        Err(e) => logs.push(LogEntry::new("error", "oci", format!("连接校验失败 · {e}"))),
    }
    result
}

#[tauri::command]
pub async fn run_discover(
    state: State<'_, AppState>,
    params: DiscoverParams,
) -> Result<DiscoverResult, String> {
    let logs = state.logs.clone();
    let result = blocking(move || oci::discover(&params)).await;
    match &result {
        Ok(d) => logs.push(LogEntry::new(
            "ok",
            "oci",
            format!(
                "discover 完成 · {} 个可用域 · {} 个子网 · {} 个镜像",
                d.availability_domains.len(),
                d.subnets.len(),
                d.images.len()
            ),
        )),
        Err(e) => logs.push(LogEntry::new("error", "oci", format!("discover 失败 · {e}"))),
    }
    result
}

#[tauri::command]
pub fn list_oci_profiles(path: String) -> Result<Vec<OciProfileSummary>, String> {
    oci::list_oci_profiles(&path)
}

#[tauri::command]
pub fn start_task(
    state: State<'_, AppState>,
    config: Option<TaskConfig>,
) -> Result<TaskRuntime, String> {
    if let Some(config) = config {
        validate_config(&config)?;
        let config_clone = config.clone();
        state.store.update(move |s| s.config = config_clone)?;
        state.task.update_config(config);
    }
    let config = state.store.snapshot().config;
    let account_type = account_type_of(&state, &config);
    state.task.start(config, &account_type)?;
    Ok(state.task.get_state())
}

#[tauri::command]
pub fn stop_task(state: State<'_, AppState>) -> TaskRuntime {
    state.task.stop()
}

#[tauri::command]
pub fn retry_now(state: State<'_, AppState>) -> Result<(), String> {
    state.task.retry_now()
}

#[tauri::command]
pub fn get_task_state(state: State<'_, AppState>) -> TaskRuntime {
    state.task.get_state()
}

#[tauri::command]
pub async fn list_instances(
    state: State<'_, AppState>,
    config: Option<TaskConfig>,
) -> Result<Vec<InstanceInfo>, String> {
    let cfg = config.unwrap_or_else(|| state.store.snapshot().config);
    let logs = state.logs.clone();
    let result = blocking(move || oci::list_instances(&cfg)).await;
    match result {
        Ok(items) => {
            *state.instances.lock().expect("instances lock") = items.clone();
            Ok(items)
        }
        Err(e) => {
            logs.push(LogEntry::new("error", "instance", format!("实例列表失败 · {e}")));
            Err(e)
        }
    }
}

#[tauri::command]
pub fn cached_instances(state: State<'_, AppState>) -> Vec<InstanceInfo> {
    state.instances.lock().expect("instances lock").clone()
}

#[tauri::command]
pub async fn instance_action(
    state: State<'_, AppState>,
    instance_id: String,
    action: String,
) -> Result<(), String> {
    let cfg = state.store.snapshot().config;
    let logs = state.logs.clone();
    let action_clone = action.clone();
    let id_clone = instance_id.clone();
    let result = blocking(move || oci::instance_action(&cfg, &id_clone, &action_clone)).await;
    match &result {
        Ok(()) => logs.push(LogEntry::new(
            "ok",
            "instance",
            format!("实例 {instance_id} · {action} 已提交"),
        )),
        Err(e) => logs.push(LogEntry::new(
            "error",
            "instance",
            format!("实例 {instance_id} · {action} 失败 · {e}"),
        )),
    }
    result
}

#[tauri::command]
pub async fn get_instance_details(state: State<'_, AppState>, instance_id: String) -> Result<InstanceDetails, String> {
    let snapshot = state.store.snapshot();
    let paths = crate::ssh::configured_paths(&snapshot.config, &snapshot.profiles);
    blocking(move || oci::instance_details(&snapshot.config, &instance_id, &paths)).await
}

#[tauri::command]
pub async fn export_instance_ssh_key(state: State<'_, AppState>, instance_id: String, kind: String, destination: String) -> Result<String, String> {
    let snapshot = state.store.snapshot();
    let paths = crate::ssh::configured_paths(&snapshot.config, &snapshot.profiles);
    // Fetch and verify again at export time; never trust an old frontend match.
    blocking(move || {
        let authorized = oci::instance_ssh_public_keys(&snapshot.config, &instance_id)?;
        let mut paths = paths;
        // Also protect the API signing key from accidental Save As replacement.
        paths.push(oci::load_profile(&snapshot.config)?.key_file);
        let path = std::path::PathBuf::from(&destination);
        crate::ssh::export_key(&authorized, &paths, &kind, &path)?;
        Ok(destination)
    }).await
}

#[tauri::command]
pub async fn get_free_quota(state: State<'_, AppState>) -> Result<FreeQuota, String> {
    let cfg = state.store.snapshot().config;
    let account_type = account_type_of(&state, &cfg);
    blocking(move || oci::free_quota(&cfg, &account_type)).await
}

#[tauri::command]
pub async fn get_idle_risk(
    state: State<'_, AppState>,
    instance_id: String,
) -> Result<IdleRisk, String> {
    let cfg = state.store.snapshot().config;
    Ok(blocking(move || Ok(oci::idle_risk(&cfg, &instance_id)))
        .await
        .unwrap_or_else(|e| IdleRisk {
            cpu: None,
            memory: None,
            network: None,
            verdict: "unknown".into(),
            note: e,
            checked_at: chrono::Utc::now().to_rfc3339(),
        }))
}

#[tauri::command]
pub fn read_logs(state: State<'_, AppState>, filter: LogFilter) -> PagedLogs {
    state.logs.query(&filter)
}

#[tauri::command]
pub fn recent_logs(state: State<'_, AppState>, limit: Option<usize>) -> Vec<LogEntry> {
    state.logs.recent(limit.unwrap_or(20))
}

#[tauri::command]
pub fn export_logs(
    state: State<'_, AppState>,
    filter: LogFilter,
    format: String,
    dir: Option<String>,
) -> Result<String, String> {
    let dir = dir
        .map(std::path::PathBuf::from)
        .or_else(dirs::download_dir)
        .unwrap_or_else(|| {
            std::path::PathBuf::from(&state.info.data_dir).join("exports")
        });
    let format = if format == "json" { "json" } else { "txt" };
    let path = state.logs.export(&filter, format, &dir)?;
    state
        .logs
        .push(LogEntry::new("info", "config", format!("日志已导出 · {path}")));
    Ok(path)
}

#[tauri::command]
pub fn clear_logs(state: State<'_, AppState>) {
    state.logs.clear();
}

#[tauri::command]
pub fn list_profiles(state: State<'_, AppState>) -> Vec<ProfileConfig> {
    state.store.snapshot().profiles
}

#[tauri::command]
pub fn save_profile(
    state: State<'_, AppState>,
    profile: ProfileConfig,
) -> Result<Vec<ProfileConfig>, String> {
    if profile.name.trim().is_empty() {
        return Err("Profile 名称不能为空".into());
    }
    let p = profile.clone();
    let snapshot = state.store.update(move |s| {
        if let Some(existing) = s.profiles.iter_mut().find(|x| x.name == p.name) {
            let saved_task = p.task.clone().or_else(|| existing.task.clone());
            *existing = p.clone();
            existing.task = saved_task;
        } else {
            s.profiles.push(p.clone());
        }
        if s.active_profile.is_empty() {
            s.active_profile = p.name.clone();
        }
        if s.active_profile == p.name {
            s.config.profile = p.name.clone();
            s.config.region = p.region.clone();
            s.config.oci_config_path = p.config_path.clone();
            s.config.ssh_key_file = p.key_file.clone();
        }
    })?;
    state.task.update_config(snapshot.config.clone());
    Ok(snapshot.profiles)
}

#[tauri::command]
pub fn delete_profile(
    state: State<'_, AppState>,
    name: String,
) -> Result<Vec<ProfileConfig>, String> {
    if state.task.is_running() {
        return Err("任务运行中，无法删除 Profile".into());
    }
    let snapshot = state.store.update(|s| {
        s.profiles.retain(|p| p.name != name);
        if s.active_profile == name {
            s.active_profile = s.profiles.first().map(|p| p.name.clone()).unwrap_or_default();
        }
    })?;
    Ok(snapshot.profiles)
}

#[tauri::command]
pub fn switch_profile(
    state: State<'_, AppState>,
    name: String,
) -> Result<TaskConfig, String> {
    if state.task.is_running() {
        return Err("任务仍在旧 profile 下运行，请先停止任务再切换".into());
    }
    let snapshot = state.store.snapshot();
    let profile = snapshot
        .profiles
        .iter()
        .find(|p| p.name == name)
        .cloned()
        .ok_or_else(|| format!("未找到 profile：{name}"))?;
    let updates = profile.clone();
    let snapshot = state.store.update(move |s| {
        // Remember the parameters of the profile we are leaving.
        let previous = s.active_profile.clone();
        let current = s.config.clone();
        if let Some(old) = s.profiles.iter_mut().find(|p| p.name == previous) {
            old.task = Some(current);
        }
        let mut next = updates
            .task
            .clone()
            .unwrap_or_else(TaskConfig::default);
        next.profile = updates.name.clone();
        next.region = updates.region.clone();
        next.oci_config_path = updates.config_path.clone();
        next.ssh_key_file = updates.key_file.clone();
        if let Some(target) = s.profiles.iter_mut().find(|p| p.name == updates.name) {
            target.task = Some(next.clone());
        }
        s.active_profile = updates.name.clone();
        s.config = next;
    })?;
    state.task.update_config(snapshot.config.clone());
    state.logs.push(LogEntry::new(
        "info",
        "config",
        format!("已切换 Profile · {}", profile.name),
    ));
    Ok(snapshot.config)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.store.snapshot().settings
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: Settings) -> Result<Settings, String> {
    let snapshot = state.store.update(move |s| s.settings = settings)?;
    Ok(snapshot.settings)
}

#[tauri::command]
pub fn send_test_notification(app: AppHandle) -> Result<(), String> {
    app.notification()
        .builder()
        .title("OCI Arm Catcher")
        .body("测试通知：桌面通知工作正常。")
        .show()
        .map_err(|e| format!("发送通知失败：{e}"))
}

#[tauri::command]
pub async fn check_update(state: State<'_, AppState>) -> Result<UpdateInfo, String> {
    let current = state.info.version.clone();
    let result = blocking(move || {
        let value = oci::http_get_json(
            "https://api.github.com/repos/inlayin/oci-catcher/releases/latest",
        )?;
        let latest = value
            .get("tag_name")
            .and_then(|v| v.as_str())
            .map(|s| s.trim_start_matches('v').to_string());
        let url = value
            .get("html_url")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let notes = value
            .get("body")
            .and_then(|v| v.as_str())
            .map(|s| s.chars().take(600).collect::<String>());
        Ok((latest, url, notes))
    })
    .await?;
    let (latest, url, notes) = result;
    let update_available = latest
        .as_deref()
        .map(|l| version_gt(l, &current))
        .unwrap_or(false);
    Ok(UpdateInfo {
        current_version: current,
        latest_version: latest,
        update_available,
        url,
        notes,
        checked_at: chrono::Utc::now().to_rfc3339(),
    })
}

fn version_gt(a: &str, b: &str) -> bool {
    let parse = |s: &str| -> Vec<u64> {
        s.trim_start_matches('v')
            .split('.')
            .map(|p| {
                p.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
                    .parse()
                    .unwrap_or(0)
            })
            .collect()
    };
    let (a, b) = (parse(a), parse(b));
    for i in 0..a.len().max(b.len()) {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    false
}

#[tauri::command]
pub fn reset_all(state: State<'_, AppState>) -> Result<TaskConfig, String> {
    state.task.stop();
    let snapshot = state.store.update(|s| {
        *s = PersistedState::default();
    })?;
    state.logs.clear();
    state.task.reset(snapshot.config.clone());
    state.logs.push(LogEntry::new(
        "warn",
        "config",
        "已删除所有本地配置",
    ));
    Ok(snapshot.config)
}

#[cfg(test)]
mod account_tests {
    use super::*;

    #[test]
    fn allowance_follows_the_configured_oci_profile_and_file() {
        let profiles = vec![ProfileConfig {
            name: "PAID".into(), region: String::new(), account_type: "payg".into(),
            config_path: "~/.oci/config".into(), key_file: String::new(), task: None,
        }];
        let mut config = TaskConfig::default();
        assert_eq!(account_type_for(&config, &profiles), "always-free");
        config.profile = "PAID".into();
        assert_eq!(account_type_for(&config, &profiles), "payg");
        config.oci_config_path = "/different/config".into();
        assert_eq!(account_type_for(&config, &profiles), "always-free");
        assert_eq!(account_type_for(&config, &[]), "always-free");
    }
}
