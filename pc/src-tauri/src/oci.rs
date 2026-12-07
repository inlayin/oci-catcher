use std::collections::BTreeMap;
use std::path::PathBuf;

use oci_request_signer::{encode, ApiError, Client, Error as OciError, Profile};
use serde::{Deserialize, Serialize};

use crate::types::{
    ConnectionInfo, DiscoverImage, DiscoverParams, DiscoverResult, DiscoverSubnet, FreeQuota,
    IdleRisk, InstanceInfo, OciProfileSummary, TaskConfig, A1_FLEX,
};

const API: &str = "/20160918";
const USER_AGENT: &str = concat!("oci-arm-catcher-pc/", env!("CARGO_PKG_VERSION"));

pub fn profile_path(config: &TaskConfig) -> PathBuf {
    oci_request_signer::expand_home(&config.oci_config_path)
}

pub fn load_profile(config: &TaskConfig) -> Result<Profile, String> {
    let mut profile = Profile::load(&profile_path(config), &config.profile).map_err(error_text)?;
    // OCI keyId uses a lowercase MD5 fingerprint. Older wizard versions saved
    // uppercase fingerprints; normalize here as well so existing profiles work.
    profile.fingerprint = profile.fingerprint.trim().to_ascii_lowercase();
    Ok(profile)
}

/// Build a signed client for the task configuration. `config.region` wins over the
/// region from `~/.oci/config` when it is set.
/// A very common 401 cause: the private key on disk and the fingerprint in
/// `~/.oci/config` belong to different keys. Fail locally with an actionable message
/// instead of sending a request that OCI will reject.
fn validate_profile_key(profile: &Profile) -> Result<(), String> {
    let pem = std::fs::read_to_string(&profile.key_file)
        .map_err(|e| format!("读取 API 私钥 {} 失败：{e}", profile.key_file.display()))?;
    if let Some(derived) = crate::setup::fingerprint_from_private_pem(&pem) {
        if crate::setup::normalize_fingerprint(&derived)
            != crate::setup::normalize_fingerprint(&profile.fingerprint)
        {
            return Err(format!(
                "本地私钥与配置指纹不一致，OCI 会返回 401。\n\
                 当前私钥对应指纹：{derived}\n\
                 配置中的指纹：{}\n\
                 请确认上传到 OCI 控制台的是当前私钥对应的公钥；或改用与控制台指纹匹配的私钥。",
                profile.fingerprint
            ));
        }
    }
    Ok(())
}

pub fn client_for(config: &TaskConfig) -> Result<Client, String> {
    let profile = load_profile(config)?;
    validate_profile_key(&profile)?;
    let region = if config.region.trim().is_empty() {
        profile.region.clone()
    } else {
        config.region.trim().to_string()
    };
    Client::builder(&profile)
        .region(region)
        .timeouts(
            std::time::Duration::from_secs(15),
            std::time::Duration::from_secs(45),
        )
        .user_agent(USER_AGENT)
        .build()
        .map_err(error_text)
}

pub fn error_text(error: OciError) -> String {
    match &error {
        OciError::Config { path, reason } => {
            format!("OCI 配置 {}：{reason}", path.display())
        }
        OciError::Key { path, reason } => format!("API 私钥 {}：{reason}", path.display()),
        OciError::Api(api) => format!(
            "{}: {} (HTTP {}){}",
            api.code,
            api.message,
            api.status,
            api.request_id
                .as_deref()
                .map(|id| format!(" · request {id}"))
                .unwrap_or_default()
        ),
        OciError::Transport(reason) => format!("网络错误：{reason}"),
        other => format!("{other}"),
    }
}

pub fn api_parts(error: &OciError) -> (String, String, bool, Option<String>) {
    match error {
        OciError::Api(api) => {
            let retryable = is_retryable(api);
            (
                api.code.clone(),
                api.message.clone(),
                retryable,
                api.request_id.clone(),
            )
        }
        OciError::Transport(reason) => (
            "NetworkError".to_string(),
            reason.clone(),
            true,
            None,
        ),
        other => ("ConfigError".to_string(), format!("{other}"), false, None),
    }
}

fn is_retryable(api: &ApiError) -> bool {
    let msg = api.message.to_ascii_lowercase();
    msg.contains("out of host capacity")
        || msg.contains("out of capacity")
        || api.status == 429
        || api.status >= 500
}

/// 401 and other hard config problems stop the task; capacity and transient errors retry.
pub fn classify(error: &OciError) -> (bool, String) {
    let (code, message, retryable, _) = api_parts(error);
    if retryable {
        let kind = if code == "NetworkError" {
            "network"
        } else {
            "capacity"
        };
        return (true, kind.to_string());
    }
    let lower = message.to_lowercase();
    let kind = if code == "NotAuthenticated" || code.contains("NotAuthenticated") {
        "auth"
    } else if lower.contains("limitexceeded") || code == "LimitExceeded" {
        "quota"
    } else if code == "NetworkError" {
        "network"
    } else {
        "config"
    };
    (false, kind.to_string())
}

pub fn random_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LaunchDetails {
    availability_domain: String,
    compartment_id: String,
    display_name: String,
    shape: String,
    shape_config: ShapeConfig,
    source_details: SourceDetails,
    create_vnic_details: VnicDetails,
    metadata: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShapeConfig {
    ocpus: f32,
    #[serde(rename = "memoryInGBs")]
    memory_in_gbs: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceDetails {
    source_type: String,
    image_id: String,
    #[serde(rename = "bootVolumeSizeInGBs", skip_serializing_if = "Option::is_none")]
    boot_volume_size_in_gbs: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VnicDetails {
    subnet_id: String,
    assign_public_ip: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawInstance {
    pub id: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub lifecycle_state: Option<String>,
    #[serde(default)]
    pub shape: Option<String>,
    #[serde(default)]
    pub shape_config: Option<RawShapeConfig>,
    #[serde(default)]
    pub availability_domain: Option<String>,
    #[serde(default)]
    pub time_created: Option<String>,
    #[serde(default)]
    pub image_id: Option<String>,
    #[serde(default)]
    pub compartment_id: Option<String>,
    #[serde(default)]
    pub source_details: Option<RawSourceDetails>,
    #[serde(default)]
    pub fault_domain: Option<String>,
    #[serde(default)]
    pub launch_mode: Option<String>,
    #[serde(default)]
    pub metadata: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawShapeConfig {
    #[serde(default)]
    pub ocpus: Option<f64>,
    #[serde(rename = "memoryInGBs", default)]
    pub memory_in_gbs: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawSourceDetails {
    #[serde(rename = "bootVolumeSizeInGBs", default)]
    pub boot_volume_size_in_gbs: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawVnicAttachment {
    #[serde(default)]
    vnic_id: Option<String>,
    #[serde(default)]
    lifecycle_state: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawVnic {
    #[serde(default)]
    id: String,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    is_primary: bool,
    #[serde(default)]
    private_ip: Option<String>,
    #[serde(default)]
    hostname_label: Option<String>,
    #[serde(default)]
    mac_address: Option<String>,
    #[serde(default)]
    public_ip: Option<String>,
    #[serde(default)]
    subnet_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawVolume {
    #[serde(rename = "sizeInGBs")]
    size_in_gbs: u64,
    lifecycle_state: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAvailabilityDomain {
    name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSubnet {
    id: String,
    #[serde(default)]
    vcn_id: Option<String>,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    cidr_block: Option<String>,
    #[serde(default)]
    prohibit_public_ip_on_vnic: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawImage {
    id: String,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    operating_system: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRegionSubscription {
    region_name: String,
    #[serde(default)]
    is_home_region: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTenancy {
    #[serde(default)]
    name: Option<String>,
}

pub fn launch(
    client: &Client,
    config: &TaskConfig,
    availability_domain: &str,
    retry_token: &str,
    ssh_public_key: &str,
) -> Result<RawInstance, OciError> {
    let details = LaunchDetails {
        availability_domain: availability_domain.to_string(),
        compartment_id: config.compartment_id.clone(),
        display_name: config.display_name.clone(),
        shape: A1_FLEX.to_string(),
        shape_config: ShapeConfig {
            ocpus: config.ocpus,
            memory_in_gbs: config.memory_gb,
        },
        source_details: SourceDetails {
            source_type: "image".to_string(),
            image_id: config.image_id.clone(),
            boot_volume_size_in_gbs: Some(config.boot_volume_gb).filter(|v| *v > 0),
        },
        create_vnic_details: VnicDetails {
            subnet_id: config.subnet_id.clone(),
            assign_public_ip: true,
        },
        metadata: BTreeMap::from([(
            "ssh_authorized_keys".to_string(),
            ssh_public_key.trim().to_string(),
        )]),
    };
    client.post(
        "iaas",
        &format!("{API}/instances/"),
        &details,
        &[("opc-retry-token", retry_token)],
    )
}

fn home_region(client: &Client) -> Option<String> {
    let path = format!("{API}/tenancies/{}/regionSubscriptions", client.tenancy());
    client
        .get::<Vec<RawRegionSubscription>>("identity", &path)
        .ok()
        .and_then(|subs| {
            subs.into_iter()
                .find(|s| s.is_home_region)
                .map(|s| s.region_name)
        })
}

pub fn check_connection(config: &TaskConfig) -> Result<ConnectionInfo, String> {
    let profile = load_profile(config)?;
    let client = client_for(config)?;
    let path = format!("{API}/tenancies/{}", profile.tenancy);
    let tenancy: RawTenancy = client.get("identity", &path).map_err(error_text)?;
    let home = home_region(&client);
    Ok(ConnectionInfo {
        ok: true,
        user: profile.user,
        tenancy: profile.tenancy,
        tenancy_name: tenancy.name,
        region: client.region().to_string(),
        home_region: home,
    })
}

pub fn discover(params: &DiscoverParams) -> Result<DiscoverResult, String> {
    let mut config = TaskConfig {
        profile: params.profile.clone(),
        oci_config_path: params.oci_config_path.clone(),
        region: params.region.clone(),
        ..TaskConfig::default()
    };
    let profile = load_profile(&config)?;
    if config.region.trim().is_empty() {
        config.region = profile.region.clone();
    }
    let client = client_for(&config)?;
    let compartment = if params.compartment_id.trim().is_empty() {
        profile.tenancy.clone()
    } else {
        params.compartment_id.trim().to_string()
    };
    let mut warnings = Vec::new();

    let tenancy: RawTenancy = client
        .get("identity", &format!("{API}/tenancies/{}", profile.tenancy))
        .map_err(error_text)?;

    let ads: Vec<RawAvailabilityDomain> = client
        .get(
            "identity",
            &format!(
                "{API}/availabilityDomains?compartmentId={}",
                encode(&profile.tenancy)
            ),
        )
        .map_err(error_text)?;

    let subnets_raw: Vec<RawSubnet> = client
        .list(
            "iaas",
            &format!("{API}/subnets?compartmentId={}&limit=100", encode(&compartment)),
        )
        .map_err(error_text)?;
    let mut subnets: Vec<DiscoverSubnet> = subnets_raw
        .into_iter()
        .filter(|s| s.prohibit_public_ip_on_vnic != Some(true))
        .map(|s| DiscoverSubnet {
            id: s.id,
            display_name: s.display_name.unwrap_or_else(|| "未命名子网".into()),
            cidr_block: s.cidr_block,
        })
        .collect();
    subnets.sort_by(|a, b| a.display_name.cmp(&b.display_name));

    let os = if params.operating_system.trim().is_empty() {
        "Oracle Linux"
    } else {
        params.operating_system.trim()
    };
    let images_path = format!(
        "{API}/images?compartmentId={}&operatingSystem={}&shape={A1_FLEX}&sortBy=TIMECREATED&sortOrder=DESC&limit=20",
        encode(&compartment),
        encode(os)
    );
    let images: Vec<DiscoverImage> = client
        .list::<RawImage>("iaas", &images_path)
        .map_err(error_text)?
        .into_iter()
        .map(|i| DiscoverImage {
            id: i.id,
            display_name: i.display_name.unwrap_or_else(|| "未命名镜像".into()),
            operating_system: i.operating_system.unwrap_or_else(|| os.to_string()),
        })
        .collect();

    if subnets.is_empty() {
        warnings.push("未找到公网子网，请确认 compartment 内有可分配公网 IP 的子网。".into());
    }
    if images.is_empty() {
        warnings.push(format!("未找到 {os} 的 A1 镜像，可换一个系统再试。"));
    }
    let home = home_region(&client);
    if let Some(home) = &home {
        if !config.region.is_empty() && &config.region != home {
            warnings.push(format!(
                "当前区域 {} 不是主区域 {home}；Always Free 资源只在主区域免费。",
                config.region
            ));
        }
    }

    let env_snippet = format!(
        "OCI_CONFIG_PATH={}\nPROFILE={}\nREGION={}\nCOMPARTMENT_ID={}\nAVAILABILITY_DOMAINS={}\nSUBNET_ID={}\nIMAGE_ID={}\nSSH_KEY_FILE={}\nOCPUS={}\nMEMORY_GB={}\nRETRY_INTERVAL={}\n",
        params.oci_config_path,
        params.profile,
        config.region,
        compartment,
        ads.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join(","),
        subnets.first().map(|s| s.id.as_str()).unwrap_or(""),
        images.first().map(|i| i.id.as_str()).unwrap_or(""),
        "~/.ssh/id_rsa.pub",
        2,
        12,
        300
    );

    Ok(DiscoverResult {
        region: config.region.clone(),
        tenancy: profile.tenancy,
        tenancy_name: tenancy.name,
        home_region: home,
        availability_domains: ads.into_iter().map(|a| a.name).collect(),
        subnets,
        images,
        env_snippet,
        warnings,
    })
}

fn display_state(state: &str) -> String {
    match state {
        "RUNNING" => "Running",
        "STOPPED" => "Stopped",
        "STARTING" => "Starting",
        "STOPPING" => "Stopping",
        "TERMINATED" => "Terminated",
        "PROVISIONING" => "Provisioning",
        _ => state,
    }
    .to_string()
}

fn fetch_public_ip(client: &Client, compartment: &str, instance_id: &str) -> (Option<String>, Option<String>) {
    let path = format!(
        "{API}/vnicAttachments?compartmentId={}&instanceId={}",
        encode(compartment),
        encode(instance_id)
    );
    let Ok(attachments) = client.get::<Vec<RawVnicAttachment>>("iaas", &path) else {
        return (None, None);
    };
    for attachment in attachments {
        let attached = attachment
            .lifecycle_state
            .as_deref()
            .map(|s| s == "ATTACHED")
            .unwrap_or(true);
        if !attached {
            continue;
        }
        let Some(vnic_id) = attachment.vnic_id else {
            continue;
        };
        let Ok(vnic) = client.get::<RawVnic>("iaas", &format!("{API}/vnics/{vnic_id}")) else {
            continue;
        };
        if vnic.public_ip.is_some() {
            return (vnic.public_ip, vnic.subnet_id);
        }
    }
    (None, None)
}

pub fn list_instances(config: &TaskConfig) -> Result<Vec<InstanceInfo>, String> {
    let client = client_for(config)?;
    let compartment = if config.compartment_id.trim().is_empty() {
        load_profile(config)?.tenancy
    } else {
        config.compartment_id.clone()
    };
    let path = format!(
        "{API}/instances?compartmentId={}&limit=100",
        encode(&compartment)
    );
    let raw: Vec<RawInstance> = client.list("iaas", &path).map_err(error_text)?;
    let mut instances = Vec::new();
    for item in raw {
        let state = item.lifecycle_state.clone().unwrap_or_default();
        if state == "TERMINATED" {
            continue;
        }
        let (public_ip, subnet_id) = if state == "RUNNING" || state == "STARTING" {
            fetch_public_ip(&client, &compartment, &item.id)
        } else {
            (None, None)
        };
        instances.push(instance_summary(item, &compartment, public_ip, subnet_id));
    }
    // Running instances first, then newest.
    instances.sort_by(|a, b| {
        let rank = |s: &str| match s {
            "Running" => 0,
            "Starting" => 1,
            "Stopping" => 2,
            "Stopped" => 3,
            _ => 4,
        };
        rank(&a.state)
            .cmp(&rank(&b.state))
            .then_with(|| b.created_at.cmp(&a.created_at))
    });
    Ok(instances)
}

fn instance_summary(item: RawInstance, compartment: &str, public_ip: Option<String>, subnet_id: Option<String>) -> InstanceInfo {
    let shape = item.shape_config.unwrap_or(RawShapeConfig { ocpus: None, memory_in_gbs: None });
    InstanceInfo {
        id: item.id,
        display_name: item.display_name.filter(|s| !s.is_empty()).unwrap_or_else(|| "未命名实例".into()),
        state: display_state(item.lifecycle_state.as_deref().unwrap_or_default()),
        shape: item.shape.unwrap_or_else(|| "未知".into()),
        ocpus: shape.ocpus.unwrap_or(0.0), memory_gb: shape.memory_in_gbs.unwrap_or(0.0),
        availability_domain: item.availability_domain.unwrap_or_default(), public_ip,
        boot_volume_gb: item.source_details.and_then(|s| s.boot_volume_size_in_gbs).unwrap_or(0),
        created_at: item.time_created.unwrap_or_default(), image_id: item.image_id, subnet_id,
        compartment_id: item.compartment_id.unwrap_or_else(|| compartment.into()),
    }
}

fn checked_instance_id(id: &str) -> Result<(), String> {
    if !id.starts_with("ocid1.instance.") || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')) {
        return Err("实例 OCID 格式不正确".into());
    }
    Ok(())
}

pub fn instance_ssh_public_keys(config: &TaskConfig, id: &str) -> Result<String, String> {
    checked_instance_id(id)?;
    let item: RawInstance = client_for(config)?.get("iaas", &format!("{API}/instances/{id}")).map_err(error_text)?;
    Ok(item.metadata.get("ssh_authorized_keys").cloned().unwrap_or_default())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawBootAttachment {
    boot_volume_id: String,
    lifecycle_state: String,
}

pub fn instance_details(config: &TaskConfig, id: &str, key_paths: &[PathBuf]) -> Result<crate::types::InstanceDetails, String> {
    use crate::types::{InstanceBootVolume, InstanceDetails, InstanceNetwork};
    checked_instance_id(id)?;
    let client = client_for(config)?;
    let item: RawInstance = client.get("iaas", &format!("{API}/instances/{id}")).map_err(error_text)?;
    let compartment = item.compartment_id.clone().unwrap_or_else(|| client.tenancy().into());
    let ssh = crate::ssh::key_info(item.metadata.get("ssh_authorized_keys").map(String::as_str).unwrap_or_default(), key_paths);
    let fault_domain = item.fault_domain.clone();
    let launch_mode = item.launch_mode.clone();
    let mut warnings = Vec::new();
    let mut image_name = None;
    let mut operating_system = None;
    if let Some(image_id) = &item.image_id {
        match client.get::<RawImage>("iaas", &format!("{API}/images/{}", encode(image_id))) {
            Ok(image) => { image_name = image.display_name; operating_system = image.operating_system; }
            Err(error) => warnings.push(format!("镜像信息读取失败：{}", error_text(error))),
        }
    }
    let default_username = operating_system.as_deref().and_then(|os| {
        let os = os.to_ascii_lowercase();
        if os.contains("ubuntu") { Some("ubuntu".into()) }
        else if os.contains("oracle linux") { Some("opc".into()) }
        else { None }
    });
    let mut networks = Vec::new();
    let path = format!("{API}/vnicAttachments?compartmentId={}&instanceId={}", encode(&compartment), encode(id));
    match client.list::<RawVnicAttachment>("iaas", &path) {
        Ok(attachments) => for attachment in attachments {
            if attachment.lifecycle_state.as_deref() != Some("ATTACHED") { continue; }
            let Some(vnic_id) = attachment.vnic_id else { continue; };
            match client.get::<RawVnic>("iaas", &format!("{API}/vnics/{}", encode(&vnic_id))) {
                Ok(vnic) => {
                    let mut subnet_name = None; let mut subnet_cidr = None; let mut vcn_id = None;
                    if let Some(subnet_id) = &vnic.subnet_id {
                        match client.get::<RawSubnet>("iaas", &format!("{API}/subnets/{}", encode(subnet_id))) {
                            Ok(subnet) => { subnet_name = subnet.display_name; subnet_cidr = subnet.cidr_block; vcn_id = subnet.vcn_id; }
                            Err(error) => warnings.push(format!("子网信息读取失败：{}", error_text(error))),
                        }
                    }
                    networks.push(InstanceNetwork {
                        id: if vnic.id.is_empty() { vnic_id } else { vnic.id },
                        name: vnic.display_name.unwrap_or_else(|| "网卡".into()), primary: vnic.is_primary,
                        public_ip: vnic.public_ip, private_ip: vnic.private_ip, hostname: vnic.hostname_label,
                        mac_address: vnic.mac_address, subnet_id: vnic.subnet_id, subnet_name, subnet_cidr, vcn_id,
                    });
                }
                Err(error) => warnings.push(format!("网卡信息读取失败：{}", error_text(error))),
            }
        },
        Err(error) => warnings.push(format!("网卡列表读取失败：{}", error_text(error))),
    }
    networks.sort_by_key(|network| !network.primary);
    let mut boot_volumes = Vec::new();
    if let Some(ad) = &item.availability_domain {
        let path = format!("{API}/bootVolumeAttachments?compartmentId={}&instanceId={}&availabilityDomain={}", encode(&compartment), encode(id), encode(ad));
        match client.list::<RawBootAttachment>("iaas", &path) {
            Ok(attachments) => for attachment in attachments {
                if attachment.lifecycle_state != "ATTACHED" { continue; }
                match client.get::<InstanceBootVolume>("iaas", &format!("{API}/bootVolumes/{}", encode(&attachment.boot_volume_id))) {
                    Ok(volume) => boot_volumes.push(volume),
                    Err(error) => warnings.push(format!("启动卷信息读取失败：{}", error_text(error))),
                }
            },
            Err(error) => warnings.push(format!("启动卷附件读取失败：{}", error_text(error))),
        }
    }
    let mut instance = instance_summary(item, &compartment,
        networks.iter().find_map(|net| net.public_ip.clone()), networks.first().and_then(|net| net.subnet_id.clone()));
    if !boot_volumes.is_empty() { instance.boot_volume_gb = boot_volumes.iter().map(|v| v.size_in_gbs).sum::<u64>().min(u32::MAX as u64) as u32; }
    let region = client.region().to_owned();
    Ok(InstanceDetails { instance, region, fault_domain, launch_mode, image_name, operating_system, default_username, networks, boot_volumes, ssh, warnings })
}

fn instance_action_request(instance_id: &str, action: &str) -> Result<(oci_request_signer::Method, String), String> {
    checked_instance_id(instance_id)?;
    let action = action.to_ascii_uppercase();
    match action.as_str() {
        "START" | "STOP" | "SOFTRESET" => Ok((oci_request_signer::Method::Post,
            format!("{API}/instances/{instance_id}?action={action}"))),
        // Keep the explicit boot-volume policy consistent with the confirmation dialog.
        "TERMINATE" => Ok((oci_request_signer::Method::Delete,
            format!("{API}/instances/{instance_id}?preserveBootVolume=false"))),
        _ => Err(format!("不支持的操作：{action}")),
    }
}

fn instance_action_with_client(client: &Client, instance_id: &str, action: &str) -> Result<(), String> {
    let (method, path) = instance_action_request(instance_id, action)?;
    let body = if matches!(method, oci_request_signer::Method::Post) { Some(b"{}".as_slice()) } else { None };
    // if-match only accepts an actual resource ETag; '*' is not a fetched ETag.
    client.request(method, "iaas", &path, body, &[]).map(|_| ()).map_err(|error| {
        let raw = error_text(error);
        let hint = if raw.contains("409") || raw.contains("IncorrectState") || raw.contains("Conflict") {
            "实例可能正在启动、停止或处理其他操作，请刷新状态后重试。"
        } else if raw.contains("401") { "请在配置页重新校验 OCI API 凭据。" }
        else if raw.contains("403") || raw.contains("404") || raw.contains("NotAuthorized") {
            "请检查实例所属区域、OCI Profile 和 IAM 实例管理权限。"
        } else if raw.contains("412") { "实例状态已变化，请刷新后重试。" }
        else { "请刷新实例状态，并到日志页查看错误详情；网络超时后请先确认 OCI 是否已接收操作。" };
        format!("实例操作失败：{raw}\n{hint}")
    })
}

pub fn instance_action(config: &TaskConfig, instance_id: &str, action: &str) -> Result<(), String> {
    instance_action_request(instance_id, action)?;
    instance_action_with_client(&client_for(config)?, instance_id, action)
}

fn volume_gbs(volumes: &[RawVolume]) -> u64 {
    // Detached volumes and volumes kept after deleting an instance still occupy
    // storage. Release the capacity only once OCI reports TERMINATED.
    volumes.iter()
        .filter(|volume| volume.lifecycle_state != "TERMINATED")
        .map(|volume| volume.size_in_gbs)
        .sum()
}

fn total_volume_gbs(client: &Client, compartment: &str) -> Result<(f64, f64), String> {
    // Boot volume lists are scoped to an AD. Discover all ADs in the region,
    // rather than using the task's (possibly restricted) AD rotation list.
    let ads: Vec<RawAvailabilityDomain> = client.list(
        "identity",
        &format!("{API}/availabilityDomains?compartmentId={}", encode(client.tenancy())),
    ).map_err(error_text)?;
    if ads.is_empty() {
        return Err("未读取到可用域，无法准确统计启动卷容量，请检查 IAM 权限。".into());
    }
    let mut boot_gbs = 0;
    for ad in ads {
        let boot: Vec<RawVolume> = client.list(
            "iaas",
            &format!("{API}/bootVolumes?compartmentId={}&availabilityDomain={}&limit=100",
                encode(compartment), encode(&ad.name)),
        ).map_err(error_text)?;
        boot_gbs += volume_gbs(&boot);
    }
    // ListVolumes without an AD filter covers all ADs; do not repeat it per AD.
    let block: Vec<RawVolume> = client.list(
        "iaas",
        &format!("{API}/volumes?compartmentId={}&limit=100", encode(compartment)),
    ).map_err(error_text)?;
    Ok((boot_gbs as f64, volume_gbs(&block) as f64))
}

/// Separate the A1 compute pool from the fixed AMD Micro instance allowance.
fn compute_usage(instances: &[InstanceInfo]) -> (f64, f64, usize) {
    let compute_states = ["Running", "Starting", "Stopping", "Provisioning"];
    let arm = instances.iter().filter(|i|
        i.shape == A1_FLEX && compute_states.contains(&i.state.as_str())
    );
    let (ocpus, memory) = arm.fold((0.0, 0.0), |(cpu, mem), i| (cpu + i.ocpus, mem + i.memory_gb));
    // Stopped Micro VMs still occupy an instance slot until terminated.
    let amd = instances.iter().filter(|i|
        i.shape == "VM.Standard.E2.1.Micro" && i.state != "Terminated"
    ).count();
    (ocpus, memory, amd)
}

pub fn free_quota(config: &TaskConfig, account_type: &str) -> Result<FreeQuota, String> {
    let client = client_for(config)?;
    let profile = load_profile(config)?;
    let compartment = if config.compartment_id.trim().is_empty() {
        profile.tenancy.clone()
    } else {
        config.compartment_id.clone()
    };
    let instances = list_instances(config)?;
    let running_count = instances.iter().filter(|i| i.state == "Running").count();
    let (ocpus_used, memory_used, amd_instances_used) = compute_usage(&instances);
    let (boot_storage_used, block_storage_used) = total_volume_gbs(&client, &compartment)?;
    let storage_used = boot_storage_used + block_storage_used;
    let (ocpus_limit, memory_limit) = if account_type == "payg" { (4.0, 24.0) } else { (2.0, 12.0) };
    let warning = if ocpus_used > ocpus_limit || memory_used > memory_limit {
        Some("已超出 Ampere A1 Always Free 计算额度，超出部分可能产生费用。".to_string())
    } else if amd_instances_used > 2 {
        Some("AMD Micro 实例超过两台免费额度，超出部分可能产生费用。".to_string())
    } else if storage_used > 200.0 {
        Some("块存储已超过 200 GB 免费额度。".to_string())
    } else {
        None
    };
    Ok(FreeQuota {
        amd_instances_used,
        amd_instances_limit: 2,
        ocpus_used,
        ocpus_limit,
        memory_used,
        memory_limit,
        storage_used,
        boot_storage_used,
        block_storage_used,
        storage_limit: 200.0,
        instance_count: instances.len(),
        running_count,
        warning,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMetricData {
    #[serde(default)]
    aggregated_datapoints: Vec<RawDatapoint>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDatapoint {
    #[serde(default)]
    value: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MetricQuery {
    namespace: String,
    query: String,
    start_time: String,
    end_time: String,
    resolution: String,
}

fn metric_mean(
    client: &Client,
    compartment: &str,
    instance_id: &str,
    metric: &str,
    start: &str,
    end: &str,
) -> Option<f64> {
    let body = MetricQuery {
        namespace: "oci_computeagent".to_string(),
        query: format!("{metric}[7d]{{resourceId = \"{instance_id}\"}}.mean()"),
        start_time: start.to_string(),
        end_time: end.to_string(),
        resolution: "1d".to_string(),
    };
    let path = format!(
        "/20180401/metrics/actions/summarizeMetricsData?compartmentId={}",
        encode(compartment)
    );
    let data: Vec<RawMetricData> = client.post("telemetry", &path, &body, &[]).ok()?;
    data.first()
        .and_then(|d| d.aggregated_datapoints.last())
        .and_then(|p| p.value)
}

pub fn idle_risk(config: &TaskConfig, instance_id: &str) -> IdleRisk {
    let checked_at = chrono::Utc::now().to_rfc3339();
    let fallback = |note: String| IdleRisk {
        cpu: None,
        memory: None,
        network: None,
        verdict: "unknown".to_string(),
        note,
        checked_at: checked_at.clone(),
    };
    let client = match client_for(config) {
        Ok(c) => c,
        Err(e) => return fallback(e),
    };
    let compartment = if config.compartment_id.trim().is_empty() {
        match load_profile(config) {
            Ok(p) => p.tenancy,
            Err(e) => return fallback(e),
        }
    } else {
        config.compartment_id.clone()
    };
    let end = chrono::Utc::now();
    let start = end - chrono::Duration::days(7);
    let (start, end) = (
        start.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        end.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    );
    let cpu = metric_mean(&client, &compartment, instance_id, "CpuUtilization", &start, &end);
    let memory = metric_mean(&client, &compartment, instance_id, "MemoryUtilization", &start, &end);
    if cpu.is_none() && memory.is_none() {
        return fallback(
            "未获取到监控指标：需在实例上安装 Oracle Cloud Agent 并启用 Compute Instance Monitoring。"
                .to_string(),
        );
    }
    let values: Vec<f64> = [cpu, memory].into_iter().flatten().collect();
    let max = values.iter().cloned().fold(0.0_f64, f64::max);
    let verdict = if max >= 20.0 {
        "safe"
    } else if max >= 10.0 {
        "near"
    } else {
        "risk"
    };
    IdleRisk {
        cpu,
        memory,
        network: None,
        verdict: verdict.to_string(),
        note: "依据最近 7 天均值估算；Oracle 以 CPU / 网络 / 内存均低于 20% 作为空闲判定。".into(),
        checked_at,
    }
}

pub fn list_oci_profiles(path: &str) -> Result<Vec<OciProfileSummary>, String> {
    let expanded = oci_request_signer::expand_home(path);
    let text = std::fs::read_to_string(&expanded)
        .map_err(|e| format!("读取 OCI 配置 {} 失败：{e}", expanded.display()))?;
    let mut names = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            let name = name.trim();
            if !name.is_empty() && !names.iter().any(|n| n == name) {
                names.push(name.to_string());
            }
        }
    }
    let mut profiles = Vec::new();
    for name in names {
        if let Ok(profile) = Profile::parse(&text, &name) {
            profiles.push(OciProfileSummary {
                name,
                region: profile.region,
                user: profile.user,
                tenancy: profile.tenancy,
                key_file: profile.key_file.display().to_string(),
                fingerprint: profile.fingerprint,
                has_passphrase: profile.pass_phrase.is_some(),
            });
        }
    }
    Ok(profiles)
}

/// A tiny helper so tests and the update checker can share HTTP plumbing.
#[cfg(test)]
mod quota_tests {
    use super::*;

    fn instance(shape: &str, state: &str, ocpus: f64, memory: f64) -> InstanceInfo {
        serde_json::from_value(serde_json::json!({
            "id": "test", "displayName": "test", "state": state, "shape": shape,
            "ocpus": ocpus, "memoryGb": memory, "availabilityDomain": "AD-1",
            "publicIp": null, "bootVolumeGb": 50, "createdAt": ""
        })).unwrap()
    }

    #[test]
    fn storage_reads_oracle_field_names_and_counts_retained_volumes() {
        let volumes: Vec<RawVolume> = serde_json::from_value(serde_json::json!([
            {"sizeInGBs": 47, "lifecycleState": "AVAILABLE"},
            {"sizeInGBs": 50, "lifecycleState": "AVAILABLE"},
            {"sizeInGBs": 100, "lifecycleState": "TERMINATED"},
            {"sizeInGBs": 20, "lifecycleState": "PROVISIONING"},
            {"sizeInGBs": 30, "lifecycleState": "TERMINATING"}
        ])).unwrap();
        assert_eq!(volume_gbs(&volumes), 147);
        assert_eq!(volume_gbs(&[]), 0);
        // Missing capacity must fail instead of silently becoming zero usage.
        assert!(serde_json::from_value::<RawVolume>(serde_json::json!({
            "sizeInGbs": 50, "lifecycleState": "AVAILABLE"
        })).is_err());
    }

    #[test]
    fn storage_queries_all_ads_and_follows_volume_pages() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        use rsa::pkcs8::EncodePrivateKey;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let responses = [
                ("/availabilityDomains?", r#"[{"name":"AD-1"},{"name":"AD-2"}]"#, ""),
                ("availabilityDomain=AD-1", r#"[{"sizeInGBs":47,"lifecycleState":"AVAILABLE"}]"#, "opc-next-page: next-page\r\n"),
                ("page=next-page", r#"[{"sizeInGBs":50,"lifecycleState":"AVAILABLE"}]"#, ""),
                ("availabilityDomain=AD-2", r#"[{"sizeInGBs":53,"lifecycleState":"AVAILABLE"}]"#, ""),
                ("/volumes?", r#"[{"sizeInGBs":50,"lifecycleState":"AVAILABLE"},{"sizeInGBs":500,"lifecycleState":"TERMINATED"}]"#, ""),
            ];
            for (expected, body, extra) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                assert!(request.contains(expected), "unexpected request: {request}");
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() { break; }
                }
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        let key = rsa::RsaPrivateKey::new(&mut rand::thread_rng(), 2048).unwrap();
        let pem = key.to_pkcs8_pem(rsa::pkcs8::LineEnding::LF).unwrap();
        let path = std::env::temp_dir().join(format!("oci-storage-mock-{}.pem", std::process::id()));
        std::fs::write(&path, pem.as_bytes()).unwrap();
        let profile = Profile {
            user: "user".into(), tenancy: "tenancy".into(), fingerprint: "aa:bb".into(),
            region: "test-region".into(), key_file: path.clone(), pass_phrase: None,
        };
        let client = Client::builder(&profile).endpoint(Some(endpoint))
            .timeouts(std::time::Duration::from_secs(5), std::time::Duration::from_secs(5))
            .build().unwrap();
        let result = total_volume_gbs(&client, "compartment");
        std::fs::remove_file(path).unwrap();
        assert_eq!(result.unwrap(), (150.0, 50.0));
        server.join().unwrap();
    }

    #[test]
    fn lifecycle_requests_use_correct_methods_bodies_and_no_wildcard_etag() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;
        use rsa::pkcs8::EncodePrivateKey;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for action in ["START", "STOP", "SOFTRESET", "TERMINATE", "CONFLICT"] {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new(); reader.read_line(&mut line).unwrap();
                let expected = if action == "TERMINATE" { "DELETE /20160918/instances/ocid1.instance.oc1.test?preserveBootVolume=false".into() }
                    else { format!("POST /20160918/instances/ocid1.instance.oc1.test?action={}", if action == "CONFLICT" { "STOP" } else { action }) };
                assert!(line.starts_with(&expected), "{line}");
                let mut length = 0;
                loop {
                    line.clear(); reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() { break; }
                    assert!(!line.to_lowercase().starts_with("if-match:"));
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") { length = value.trim().parse::<usize>().unwrap(); }
                }
                let mut body = vec![0; length]; reader.read_exact(&mut body).unwrap();
                assert_eq!(body, if action == "TERMINATE" { b"".as_slice() } else { b"{}".as_slice() });
                let response = if action == "CONFLICT" { "HTTP/1.1 409 Conflict\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}" } else if action == "TERMINATE" { "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n" }
                    else { "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}" };
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        let key = rsa::RsaPrivateKey::new(&mut rand::thread_rng(), 2048).unwrap();
        let path = std::env::temp_dir().join(format!("oci-actions-{:032x}.pem",rand::random::<u128>()));
        std::fs::write(&path,key.to_pkcs8_pem(rsa::pkcs8::LineEnding::LF).unwrap().as_bytes()).unwrap();
        let profile = Profile { user:"user".into(),tenancy:"tenancy".into(),fingerprint:"aa:bb".into(),region:"test-region".into(),key_file:path.clone(),pass_phrase:None };
        let client = Client::builder(&profile).endpoint(Some(endpoint)).timeouts(std::time::Duration::from_secs(5),std::time::Duration::from_secs(5)).build().unwrap();
        std::fs::remove_file(path).unwrap();
        for action in ["START","STOP","SOFTRESET","TERMINATE"] { instance_action_with_client(&client,"ocid1.instance.oc1.test",action).unwrap(); }
        let error = instance_action_with_client(&client,"ocid1.instance.oc1.test","STOP").unwrap_err();
        assert!(error.contains("409") && error.contains("刷新状态"), "{error}");
        server.join().unwrap();
    }

    #[test]
    fn lifecycle_rejects_invalid_ids_and_actions_before_any_request() {
        assert!(instance_action_request("ocid1.instance.test?action=STOP","START").is_err());
        assert!(instance_action_request("ocid1.instance.test","DELETE").is_err());
        assert!(instance_action_request("ocid1.instance.test","start").is_ok());
    }

    #[test]
    fn amd_and_other_shapes_do_not_consume_a1_allowance() {
        let instances = vec![
            instance(A1_FLEX, "Running", 2.0, 12.0),
            instance("VM.Standard.E2.1.Micro", "Running", 0.125, 1.0),
            instance("VM.Standard.E2.1.Micro", "Stopped", 0.125, 1.0),
            instance("VM.Standard.E4.Flex", "Running", 4.0, 64.0),
        ];
        assert_eq!(compute_usage(&instances), (2.0, 12.0, 2));
    }

    #[test]
    fn a1_transitions_count_but_stopped_and_terminated_instances_do_not() {
        let instances = vec![
            instance(A1_FLEX, "Starting", 1.0, 6.0),
            instance(A1_FLEX, "Provisioning", 1.0, 6.0),
            instance(A1_FLEX, "Stopped", 2.0, 12.0),
            instance("VM.Standard.E2.1.Micro", "Terminated", 0.125, 1.0),
        ];
        assert_eq!(compute_usage(&instances), (2.0, 12.0, 0));
        assert_eq!(compute_usage(&[]), (0.0, 0.0, 0));
    }
}
