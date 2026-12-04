use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use oci_request_signer::Client;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

use crate::logs::LogStore;
use crate::oci;
use crate::store::Store;
use crate::types::{
    AdRuntime, InstanceInfo, LogEntry, TaskConfig, TaskError, TaskRuntime,
};

struct RuntimeState {
    runtime: TaskRuntime,
    config: TaskConfig,
    stop: bool,
    retry_now: bool,
}

struct Shared {
    state: Mutex<RuntimeState>,
    cv: Condvar,
    app: AppHandle,
    logs: Arc<LogStore>,
    store: Arc<Store>,
    running: AtomicBool,
}

pub struct TaskManager {
    shared: Arc<Shared>,
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn mask_token(token: &str) -> String {
    if token.len() > 10 {
        format!("{}…{}", &token[..6], &token[token.len() - 2..])
    } else {
        token.to_string()
    }
}

fn ad_runtime(name: &str) -> AdRuntime {
    AdRuntime {
        name: name.to_string(),
        status: "unknown".to_string(),
        attempts: 0,
        last_probe_at: None,
    }
}

impl TaskManager {
    pub fn new(
        app: AppHandle,
        logs: Arc<LogStore>,
        store: Arc<Store>,
        config: TaskConfig,
    ) -> Self {
        let mut runtime = TaskRuntime::default();
        runtime.interval_sec = config.retry_interval_sec;
        runtime.ad_stats = config
            .availability_domains
            .iter()
            .map(|ad| ad_runtime(ad))
            .collect();
        let shared = Arc::new(Shared {
            state: Mutex::new(RuntimeState {
                runtime,
                config,
                stop: false,
                retry_now: false,
            }),
            cv: Condvar::new(),
            app,
            logs,
            store,
            running: AtomicBool::new(false),
        });
        Self { shared }
    }

    pub fn get_state(&self) -> TaskRuntime {
        self.shared.state.lock().expect("task lock").runtime.clone()
    }

    pub fn update_config(&self, config: TaskConfig) {
        let mut st = self.shared.state.lock().expect("task lock");
        st.config = config.clone();
        st.runtime.interval_sec = config.retry_interval_sec;
        for ad in &config.availability_domains {
            if !st.runtime.ad_stats.iter().any(|a| &a.name == ad) {
                st.runtime.ad_stats.push(ad_runtime(ad));
            }
        }
        st.runtime
            .ad_stats
            .retain(|a| config.availability_domains.contains(&a.name));
    }

    pub fn is_running(&self) -> bool {
        self.shared.running.load(Ordering::SeqCst)
    }

    pub fn start(&self, config: TaskConfig, account_type: &str) -> Result<(), String> {
        if self.is_running() {
            return Err("任务已在运行中".into());
        }
        let ads = config.plan_ads();
        if ads.is_empty() {
            return Err("请先在配置页选择至少一个可用域".into());
        }
        if config.compartment_id.trim().is_empty() {
            return Err("请填写 Compartment ID".into());
        }
        if config.subnet_id.trim().is_empty() {
            return Err("请填写公网子网 ID".into());
        }
        if config.image_id.trim().is_empty() {
            return Err("请选择 ARM 镜像".into());
        }
        let key_path = oci_request_signer::expand_home(&config.ssh_key_file);
        let ssh_key = std::fs::read_to_string(&key_path)
            .map_err(|e| format!("读取 SSH 公钥 {} 失败：{e}", key_path.display()))?;
        if !ssh_key.contains("ssh-") {
            return Err("SSH 公钥格式不正确".into());
        }
        // Build the client up front so bad credentials fail before the task starts.
        let client: Client = oci::client_for(&config)?;

        {
            let mut st = self.shared.state.lock().expect("task lock");
            st.runtime = TaskRuntime {
                status: "validating".into(),
                attempts: 0,
                started_at: Some(now_rfc3339()),
                next_attempt_at: None,
                current_ad: ads.first().cloned(),
                rotation_index: 0,
                retry_token: None,
                last_error: None,
                instance_id: None,
                interval_sec: config.retry_interval_sec,
                ad_stats: config
                    .availability_domains
                    .iter()
                    .map(|ad| ad_runtime(ad))
                    .collect(),
                updated_at: Some(now_rfc3339()),
                message: Some("正在校验参数".into()),
            };
            st.config = config.clone();
            st.stop = false;
            st.retry_now = false;
        }
        self.shared.running.store(true, Ordering::SeqCst);
        self.publish_state();
        self.log(
            "info",
            "task",
            format!(
                "任务启动 · profile {} · {} 个可用域 · 间隔 {} 秒 · 账户类型 {}",
                config.profile,
                ads.len(),
                config.retry_interval_sec,
                account_type
            ),
        );

        let shared = self.shared.clone();
        std::thread::spawn(move || run_loop(shared, client, ssh_key, ads));
        Ok(())
    }

    pub fn stop(&self) -> TaskRuntime {
        {
            let mut st = self.shared.state.lock().expect("task lock");
            st.stop = true;
            if st.runtime.status == "waiting" || st.runtime.status == "running" {
                st.runtime.status = "stopping".into();
                st.runtime.updated_at = Some(now_rfc3339());
                st.runtime.message = Some("正在停止任务".into());
            }
        }
        self.shared.cv.notify_all();
        self.log("info", "task", "用户请求停止任务");
        self.publish_state();
        self.get_state()
    }

    pub fn reset(&self, config: TaskConfig) {
        {
            let mut st = self.shared.state.lock().expect("task lock");
            st.stop = true;
            st.retry_now = false;
        }
        self.shared.cv.notify_all();
        self.shared.running.store(false, Ordering::SeqCst);
        {
            let mut st = self.shared.state.lock().expect("task lock");
            let mut runtime = TaskRuntime::default();
            runtime.interval_sec = config.retry_interval_sec;
            st.runtime = runtime;
            st.config = config;
            // Keep `stop` set so a thread that was mid-flight exits; `start` clears it.
        }
        self.publish_state();
    }

    pub fn retry_now(&self) -> Result<(), String> {
        if !self.is_running() {
            return Err("任务未在运行".into());
        }
        {
            let mut st = self.shared.state.lock().expect("task lock");
            st.retry_now = true;
        }
        self.shared.cv.notify_all();
        Ok(())
    }

    fn log(&self, level: &str, source: &str, message: impl Into<String>) {
        self.shared
            .logs
            .push(LogEntry::new(level, source, message));
    }

    fn publish_state(&self) {
        let runtime = self.get_state();
        let _ = self.shared.app.emit("task://state", &runtime);
    }

}

fn run_loop(shared: Arc<Shared>, client: Client, ssh_key: String, mut plan: Vec<String>) {
    let mut ad_index = 0usize;
    let mut token = oci::random_token();
    let mut attempts = 0u64;
    let mut consecutive_failures = 0u64;

    loop {
        let (config, interval, max_attempts) = {
            let st = shared.state.lock().expect("task lock");
            if st.stop {
                drop(st);
                finish(&shared, "stopped", Some("任务已停止"), None);
                return;
            }
            let latest = st.config.plan_ads();
            if !latest.is_empty() {
                plan = latest;
            }
            (
                st.config.clone(),
                st.config.retry_interval_sec.max(1),
                st.config.max_attempts,
            )
        };
        if plan.is_empty() {
            finish(&shared, "error", Some("没有可用的可用域"), None);
            return;
        }
        if ad_index >= plan.len() {
            ad_index = 0;
        }
        let ad = plan[ad_index].clone();

        {
            let mut st = shared.state.lock().expect("task lock");
            if st.stop {
                drop(st);
                finish(&shared, "stopped", Some("任务已停止"), None);
                return;
            }
            st.runtime.status = "waiting".into();
            st.runtime.current_ad = Some(ad.clone());
            st.runtime.rotation_index = ad_index;
            st.runtime.retry_token = Some(mask_token(&token));
            st.runtime.interval_sec = interval;
            st.runtime.next_attempt_at = Some(
                (chrono::Utc::now() + chrono::Duration::seconds(interval as i64))
                    .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            );
            st.runtime.updated_at = Some(now_rfc3339());
            st.runtime.message = Some(format!("等待 {interval} 秒后尝试 {ad}"));
        }
        publish(&shared);

        // Wait for the interval, an explicit retry, or a stop.
        {
            let deadline = Instant::now() + Duration::from_secs(interval);
            let mut st = shared.state.lock().expect("task lock");
            loop {
                if st.stop || st.retry_now {
                    break;
                }
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                let (guard, _) = shared
                    .cv
                    .wait_timeout(st, deadline - now)
                    .expect("task wait");
                st = guard;
            }
            if st.stop {
                drop(st);
                finish(&shared, "stopped", Some("任务已停止"), None);
                return;
            }
            st.retry_now = false;
            st.runtime.status = "running".into();
            st.runtime.next_attempt_at = None;
            attempts += 1;
            st.runtime.attempts = attempts;
            st.runtime.updated_at = Some(now_rfc3339());
            st.runtime.message = Some(format!("第 {attempts} 次尝试 · {ad}"));
            for stat in st.runtime.ad_stats.iter_mut() {
                if stat.name == ad {
                    stat.status = "trying".into();
                    stat.attempts += 1;
                    stat.last_probe_at = Some(now_rfc3339());
                }
            }
        }
        publish(&shared);
        shared.logs.push(LogEntry::new(
            "info",
            "oci",
            format!(
                "attempt {attempts} start · LaunchInstance AD={ad} token={}",
                mask_token(&token)
            ),
        ));

        let started = Instant::now();
        let result = oci::launch(&client, &config, &ad, &token, &ssh_key);
        let duration_ms = started.elapsed().as_millis() as u64;

        match result {
            Ok(instance) => {
                let instance_id = instance.id.clone();
                let display_name = instance
                    .display_name
                    .clone()
                    .unwrap_or_else(|| config.display_name.clone());
                {
                    let mut st = shared.state.lock().expect("task lock");
                    st.runtime.status = "success".into();
                    st.runtime.instance_id = Some(instance_id.clone());
                    st.runtime.next_attempt_at = None;
                    st.runtime.last_error = None;
                    st.runtime.updated_at = Some(now_rfc3339());
                    st.runtime.message = Some(format!("已创建实例 {display_name}"));
                    for stat in st.runtime.ad_stats.iter_mut() {
                        if stat.name == ad {
                            stat.status = "available".into();
                        }
                    }
                }
                shared.running.store(false, Ordering::SeqCst);
                shared.logs.push(LogEntry {
                    ts: now_rfc3339(),
                    level: "ok".into(),
                    source: "task".into(),
                    message: format!("抢机成功 · {display_name} · {instance_id}"),
                    duration_ms: Some(duration_ms),
                    request_id: None,
                });
                publish(&shared);
                let _ = shared.app.emit(
                    "task://success",
                    InstanceInfo {
                        id: instance_id.clone(),
                        display_name: display_name.clone(),
                        state: "Provisioning".into(),
                        shape: config.shape.clone(),
                        ocpus: config.ocpus as f64,
                        memory_gb: config.memory_gb as f64,
                        availability_domain: ad.clone(),
                        public_ip: None,
                        boot_volume_gb: config.boot_volume_gb,
                        created_at: now_rfc3339(),
                        image_id: Some(config.image_id.clone()),
                        subnet_id: Some(config.subnet_id.clone()),
                        compartment_id: config.compartment_id.clone(),
                    },
                );
                let settings = shared.store.snapshot().settings;
                if settings.notifications.on_success {
                    notify(
                        &shared,
                        "抢到实例了",
                        &format!(
                            "{display_name} · {ad}\n{instance_id}\n公网 IP 稍后在实例页刷新可见。"
                        ),
                    );
                    shared.logs.push(LogEntry::new("ok", "notify", "已发送抢机成功通知"));
                }
                return;
            }
            Err(error) => {
                let (code, message, retryable, request_id) = oci::api_parts(&error);
                let (_, kind) = oci::classify(&error);
                consecutive_failures += 1;
                {
                    let mut st = shared.state.lock().expect("task lock");
                    st.runtime.last_error = Some(TaskError {
                        code: code.clone(),
                        message: message.clone(),
                        retryable,
                    });
                    st.runtime.updated_at = Some(now_rfc3339());
                    for stat in st.runtime.ad_stats.iter_mut() {
                        if stat.name == ad {
                            stat.status = if retryable {
                                "capacity".into()
                            } else {
                                "error".into()
                            };
                        }
                    }
                }
                shared.logs.push(LogEntry {
                    ts: now_rfc3339(),
                    level: if retryable { "warn" } else { "error" }.into(),
                    source: "oci".into(),
                    message: format!(
                        "attempt {attempts} failed · {code}: {message} (AD {ad})"
                    ),
                    duration_ms: Some(duration_ms),
                    request_id,
                });
                let _ = shared.app.emit(
                    "task://attempt",
                    serde_json::json!({
                        "attempt": attempts,
                        "availabilityDomain": ad,
                        "code": code,
                        "message": message,
                        "retryable": retryable,
                        "at": now_rfc3339(),
                    }),
                );

                if !retryable {
                    let reason = match kind.as_str() {
                        "auth" => "鉴权失败：请检查 OCI 配置、密钥指纹与区域",
                        "quota" => "免费额度已用尽：请降低 OCPU / 内存或删除实例",
                        _ => "配置错误：请检查 compartment / subnet / image",
                    };
                    let settings = shared.store.snapshot().settings;
                    if settings.notifications.on_failure {
                        notify(&shared, "抢机任务已停止", &format!("{reason}\n{code}: {message}"));
                    }
                    finish(&shared, "error", Some(reason), Some((code, message)));
                    return;
                }

                if let Some(max) = max_attempts {
                    if attempts >= max {
                        let settings = shared.store.snapshot().settings;
                        if settings.notifications.on_failure {
                            notify(
                                &shared,
                                "抢机任务已停止",
                                &format!("已达到最大尝试次数 {max}，未捕获容量窗口。"),
                            );
                        }
                        finish(
                            &shared,
                            "stopped",
                            Some(&format!("已达到最大尝试次数 {max}")),
                            None,
                        );
                        return;
                    }
                }

                let settings = shared.store.snapshot().settings;
                if settings.notifications.on_failure
                    && settings.failure_threshold > 0
                    && consecutive_failures % settings.failure_threshold == 0
                {
                    notify(
                        &shared,
                        "抢机任务持续失败",
                        &format!(
                            "已连续失败 {consecutive_failures} 次，最近错误：{code}: {message}"
                        ),
                    );
                }

                // A network error may have created the instance; resend the same
                // request with the same token. Everything else moves to the next AD.
                if kind == "network" {
                    shared.logs.push(LogEntry::new(
                        "warn",
                        "task",
                        "网络异常，使用相同 retry-token 重发同一请求",
                    ));
                } else {
                    ad_index = (ad_index + 1) % plan.len();
                    token = oci::random_token();
                    let next = &plan[ad_index];
                    shared.logs.push(LogEntry::new(
                        "info",
                        "task",
                        format!("rotate availability domain → {next}"),
                    ));
                }
                {
                    let mut st = shared.state.lock().expect("task lock");
                    st.runtime.retry_token = Some(mask_token(&token));
                }
                publish(&shared);
            }
        }
    }
}

fn publish(shared: &Arc<Shared>) {
    let runtime = shared.state.lock().expect("task lock").runtime.clone();
    let _ = shared.app.emit("task://state", &runtime);
}

fn finish(shared: &Arc<Shared>, status: &str, message: Option<&str>, error: Option<(String, String)>) {
    {
        let mut st = shared.state.lock().expect("task lock");
        st.runtime.status = status.to_string();
        st.runtime.next_attempt_at = None;
        st.runtime.updated_at = Some(now_rfc3339());
        st.runtime.message = message.map(|m| m.to_string());
        if let Some((code, msg)) = &error {
            st.runtime.last_error = Some(TaskError {
                code: code.clone(),
                message: msg.clone(),
                retryable: false,
            });
        }
    }
    shared.running.store(false, Ordering::SeqCst);
    let level = if status == "error" { "error" } else { "info" };
    shared.logs.push(LogEntry::new(
        level,
        "task",
        message.unwrap_or(status).to_string(),
    ));
    publish(shared);
    if status == "error" {
        let runtime = shared.state.lock().expect("task lock").runtime.clone();
        let _ = shared.app.emit("task://error", runtime.last_error);
    }
}

fn notify(shared: &Arc<Shared>, title: &str, body: &str) {
    let settings = shared.store.snapshot().settings;
    if !settings.notifications.desktop {
        return;
    }
    let mut builder = shared
        .app
        .notification()
        .builder()
        .title(title)
        .body(body);
    if settings.notifications.sound {
        builder = builder.sound("default");
    }
    if let Err(e) = builder.show() {
        shared.logs.push(LogEntry::new(
            "warn",
            "notify",
            format!("桌面通知发送失败：{e}"),
        ));
    }
}
