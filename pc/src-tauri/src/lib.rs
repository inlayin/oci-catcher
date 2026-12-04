mod commands;
mod logs;
mod oci;
mod setup;
mod ssh;
mod store;
mod task;
mod types;
mod updates;

use std::sync::{Arc, Mutex};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WindowEvent};

use commands::AppState;
use logs::LogStore;
use store::Store;
use task::TaskManager;
use types::AppInfo;

const BUILD_DATE: &str = "2026-12-04";

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("OCI Arm Catcher")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&config_dir)?;
            std::fs::create_dir_all(&data_dir)?;

            let store = Arc::new(
                Store::new(config_dir.join("config.json")).map_err(std::io::Error::other)?,
            );
            let logs = Arc::new(LogStore::new(data_dir.join("logs.jsonl")));
            logs.attach(app.handle().clone());
            let snapshot = store.snapshot();
            let task = Arc::new(TaskManager::new(
                app.handle().clone(),
                logs.clone(),
                store.clone(),
                snapshot.config.clone(),
            ));
            let tray_enabled = snapshot.settings.runtime.tray;
            let info = AppInfo {
                version: env!("CARGO_PKG_VERSION").to_string(),
                build_date: BUILD_DATE.to_string(),
                config_dir: config_dir.display().to_string(),
                data_dir: data_dir.display().to_string(),
                os: format!("{} · {}", std::env::consts::OS, std::env::consts::ARCH),
            };
            app.manage(AppState {
                store,
                logs,
                task,
                instances: Mutex::new(Vec::new()),
                info,
                tray_ok: std::sync::atomic::AtomicBool::new(false),
            });

            if tray_enabled {
                match build_tray(app.handle()) {
                    Ok(()) => app
                        .state::<AppState>()
                        .tray_ok
                        .store(true, std::sync::atomic::Ordering::SeqCst),
                    Err(e) => eprintln!("创建托盘图标失败：{e}"),
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.app_handle().state::<AppState>();
                let tray_ok = state
                    .tray_ok
                    .load(std::sync::atomic::Ordering::SeqCst);
                if tray_ok && state.store.snapshot().settings.runtime.tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_info,
            commands::get_config,
            commands::save_config,
            commands::check_connection,
            commands::run_discover,
            commands::list_oci_profiles,
            commands::start_task,
            commands::stop_task,
            commands::retry_now,
            commands::get_task_state,
            commands::list_instances,
            commands::cached_instances,
            commands::instance_action,
            commands::get_instance_details,
            commands::export_instance_ssh_key,
            commands::get_free_quota,
            commands::get_idle_risk,
            commands::read_logs,
            commands::recent_logs,
            commands::export_logs,
            commands::clear_logs,
            commands::list_profiles,
            commands::save_profile,
            commands::delete_profile,
            commands::switch_profile,
            commands::get_settings,
            commands::save_settings,
            commands::send_test_notification,
            commands::check_update,
            commands::reset_all,
            setup::generate_oci_api_key,
            setup::init_oci_profile,
            setup::generate_ssh_key,
        ])
        .build(tauri::generate_context!())
        .expect("error while building OCI Arm Catcher")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                show_main_window(_app);
            }
        });
}
