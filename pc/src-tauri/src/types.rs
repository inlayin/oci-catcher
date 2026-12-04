use serde::{Deserialize, Serialize};

pub const A1_FLEX: &str = "VM.Standard.A1.Flex";

fn default_shape() -> String {
    A1_FLEX.to_string()
}
fn default_ocpus() -> f32 {
    2.0
}
fn default_memory() -> f32 {
    12.0
}
fn default_boot() -> u32 {
    50
}
fn default_interval() -> u64 {
    300
}
fn default_display_name() -> String {
    "arm-free-1".to_string()
}
fn default_oci_config() -> String {
    "~/.oci/config".to_string()
}
fn default_profile_name() -> String {
    "DEFAULT".to_string()
}
fn default_ssh_key() -> String {
    "~/.ssh/id_ed25519.pub".to_string()
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskConfig {
    #[serde(default = "default_profile_name")]
    pub profile: String,
    #[serde(default = "default_oci_config")]
    pub oci_config_path: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub compartment_id: String,
    #[serde(default)]
    pub availability_domains: Vec<String>,
    /// Availability domains the user switched off in the rotation list.
    #[serde(default)]
    pub disabled_availability_domains: Vec<String>,
    #[serde(default)]
    pub subnet_id: String,
    #[serde(default)]
    pub image_id: String,
    #[serde(default = "default_ssh_key")]
    pub ssh_key_file: String,
    #[serde(default = "default_shape")]
    pub shape: String,
    #[serde(default = "default_ocpus")]
    pub ocpus: f32,
    #[serde(default = "default_memory")]
    pub memory_gb: f32,
    #[serde(default = "default_boot")]
    pub boot_volume_gb: u32,
    #[serde(default = "default_display_name")]
    pub display_name: String,
    #[serde(default = "default_interval")]
    pub retry_interval_sec: u64,
    #[serde(default)]
    pub max_attempts: Option<u64>,
    #[serde(default = "default_true")]
    pub rotate_availability_domains: bool,
}

impl Default for TaskConfig {
    fn default() -> Self {
        Self {
            profile: default_profile_name(),
            oci_config_path: default_oci_config(),
            region: String::new(),
            compartment_id: String::new(),
            availability_domains: Vec::new(),
            disabled_availability_domains: Vec::new(),
            subnet_id: String::new(),
            image_id: String::new(),
            ssh_key_file: default_ssh_key(),
            shape: default_shape(),
            ocpus: default_ocpus(),
            memory_gb: default_memory(),
            boot_volume_gb: default_boot(),
            display_name: default_display_name(),
            retry_interval_sec: default_interval(),
            max_attempts: None,
            rotate_availability_domains: true,
        }
    }
}

impl TaskConfig {
    pub fn enabled_ads(&self) -> Vec<String> {
        let ads: Vec<String> = self
            .availability_domains
            .iter()
            .filter(|ad| !self.disabled_availability_domains.contains(ad))
            .cloned()
            .collect();
        if ads.is_empty() {
            self.availability_domains.clone()
        } else {
            ads
        }
    }

    pub fn plan_ads(&self) -> Vec<String> {
        let enabled = self.enabled_ads();
        if self.rotate_availability_domains {
            enabled
        } else {
            enabled.into_iter().take(1).collect()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSettings {
    #[serde(default = "default_true")]
    pub desktop: bool,
    #[serde(default = "default_true")]
    pub sound: bool,
    #[serde(default = "default_true")]
    pub on_success: bool,
    #[serde(default = "default_true")]
    pub on_failure: bool,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            desktop: true,
            sound: true,
            on_success: true,
            on_failure: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSettings {
    #[serde(default)]
    pub autostart: bool,
    #[serde(default = "default_true")]
    pub tray: bool,
    #[serde(default = "default_true")]
    pub check_updates: bool,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_theme")]
    pub theme: String,
}

fn default_language() -> String {
    "zh-CN".to_string()
}
fn default_theme() -> String {
    "dark".to_string()
}

impl Default for RuntimeSettings {
    fn default() -> Self {
        Self {
            autostart: false,
            tray: true,
            check_updates: true,
            language: default_language(),
            theme: default_theme(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub notifications: NotificationSettings,
    #[serde(default)]
    pub runtime: RuntimeSettings,
    #[serde(default = "default_failure_threshold")]
    pub failure_threshold: u64,
}

fn default_failure_threshold() -> u64 {
    50
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            notifications: NotificationSettings::default(),
            runtime: RuntimeSettings::default(),
            failure_threshold: default_failure_threshold(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileConfig {
    pub name: String,
    #[serde(default)]
    pub region: String,
    #[serde(default = "default_account_type")]
    pub account_type: String,
    #[serde(default = "default_oci_config")]
    pub config_path: String,
    #[serde(default)]
    pub key_file: String,
    /// Last task parameters used with this profile.
    #[serde(default)]
    pub task: Option<TaskConfig>,
}

fn default_account_type() -> String {
    "always-free".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedState {
    #[serde(default)]
    pub config: TaskConfig,
    #[serde(default)]
    pub settings: Settings,
    #[serde(default)]
    pub profiles: Vec<ProfileConfig>,
    #[serde(default)]
    pub active_profile: String,
}

impl Default for PersistedState {
    fn default() -> Self {
        Self {
            config: TaskConfig::default(),
            settings: Settings::default(),
            profiles: Vec::new(),
            active_profile: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AdRuntime {
    pub name: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub attempts: u64,
    #[serde(default)]
    pub last_probe_at: Option<String>,
}

pub fn default_task_status() -> String {
    "idle".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRuntime {
    #[serde(default = "default_task_status")]
    pub status: String,
    #[serde(default)]
    pub attempts: u64,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub next_attempt_at: Option<String>,
    #[serde(default)]
    pub current_ad: Option<String>,
    #[serde(default)]
    pub rotation_index: usize,
    #[serde(default)]
    pub retry_token: Option<String>,
    #[serde(default)]
    pub last_error: Option<TaskError>,
    #[serde(default)]
    pub instance_id: Option<String>,
    #[serde(default)]
    pub interval_sec: u64,
    #[serde(default)]
    pub ad_stats: Vec<AdRuntime>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
}

impl Default for TaskRuntime {
    fn default() -> Self {
        Self {
            status: "idle".into(),
            attempts: 0,
            started_at: None,
            next_attempt_at: None,
            current_ad: None,
            rotation_index: 0,
            retry_token: None,
            last_error: None,
            instance_id: None,
            interval_sec: 0,
            ad_stats: Vec::new(),
            updated_at: None,
            message: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskError {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub retryable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceInfo {
    pub id: String,
    pub display_name: String,
    pub state: String,
    pub shape: String,
    pub ocpus: f64,
    pub memory_gb: f64,
    pub availability_domain: String,
    pub public_ip: Option<String>,
    pub boot_volume_gb: u32,
    pub created_at: String,
    #[serde(default)]
    pub image_id: Option<String>,
    #[serde(default)]
    pub subnet_id: Option<String>,
    #[serde(default)]
    pub compartment_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub ts: String,
    pub level: String,
    pub source: String,
    pub message: String,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub request_id: Option<String>,
}

impl LogEntry {
    pub fn new(level: &str, source: &str, message: impl Into<String>) -> Self {
        Self {
            ts: chrono::Utc::now().to_rfc3339(),
            level: level.to_string(),
            source: source.to_string(),
            message: message.into(),
            duration_ms: None,
            request_id: None,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LogFilter {
    pub search: String,
    pub level: String,
    pub source: String,
    pub since_hours: Option<u64>,
    pub page: u32,
    pub page_size: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PagedLogs {
    pub items: Vec<LogEntry>,
    pub total: usize,
    pub page: u32,
    pub page_size: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeQuota {
    pub amd_instances_used: usize,
    pub amd_instances_limit: usize,
    pub ocpus_used: f64,
    pub ocpus_limit: f64,
    pub memory_used: f64,
    pub memory_limit: f64,
    pub storage_used: f64,
    pub boot_storage_used: f64,
    pub block_storage_used: f64,
    pub storage_limit: f64,
    pub instance_count: usize,
    pub running_count: usize,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdleRisk {
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
    pub network: Option<f64>,
    pub verdict: String,
    pub note: String,
    pub checked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverSubnet {
    pub id: String,
    pub display_name: String,
    pub cidr_block: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverImage {
    pub id: String,
    pub display_name: String,
    pub operating_system: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverResult {
    pub region: String,
    pub tenancy: String,
    pub tenancy_name: Option<String>,
    pub home_region: Option<String>,
    pub availability_domains: Vec<String>,
    pub subnets: Vec<DiscoverSubnet>,
    pub images: Vec<DiscoverImage>,
    pub env_snippet: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    pub ok: bool,
    pub user: String,
    pub tenancy: String,
    pub tenancy_name: Option<String>,
    pub region: String,
    pub home_region: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OciProfileSummary {
    pub name: String,
    pub region: String,
    pub user: String,
    pub tenancy: String,
    pub key_file: String,
    pub fingerprint: String,
    pub has_passphrase: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub url: Option<String>,
    pub notes: Option<String>,
    pub checked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub build_date: String,
    pub config_dir: String,
    pub data_dir: String,
    pub os: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverParams {
    #[serde(default = "default_oci_config")]
    pub oci_config_path: String,
    #[serde(default = "default_profile_name")]
    pub profile: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub compartment_id: String,
    #[serde(default)]
    pub operating_system: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceNetwork {
    pub id: String,
    pub name: String,
    pub primary: bool,
    pub public_ip: Option<String>,
    pub private_ip: Option<String>,
    pub hostname: Option<String>,
    pub mac_address: Option<String>,
    pub subnet_id: Option<String>,
    pub subnet_name: Option<String>,
    pub subnet_cidr: Option<String>,
    pub vcn_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceBootVolume {
    pub id: String,
    pub display_name: String,
    #[serde(rename = "sizeInGBs")]
    pub size_in_gbs: u64,
    pub lifecycle_state: String,
    #[serde(rename = "vpusPerGB", default)]
    pub vpus_per_gb: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceDetails {
    pub instance: InstanceInfo,
    pub region: String,
    pub fault_domain: Option<String>,
    pub launch_mode: Option<String>,
    pub image_name: Option<String>,
    pub operating_system: Option<String>,
    pub default_username: Option<String>,
    pub networks: Vec<InstanceNetwork>,
    pub boot_volumes: Vec<InstanceBootVolume>,
    pub ssh: crate::ssh::SshKeyInfo,
    pub warnings: Vec<String>,
}
