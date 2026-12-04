import { invoke } from "@tauri-apps/api/core";
import type {
  AppInfo,
  ConnectionInfo,
  DiscoverResult,
  FreeQuota,
  GeneratedOciKey,
  GeneratedSshKey,
  IdleRisk,
  InitOciParams,
  InitOciResult,
  InstanceInfo,
  InstanceDetails,
  LogEntry,
  LogFilter,
  OciProfileSummary,
  PagedLogs,
  ProfileConfig,
  Settings,
  TaskConfig,
  TaskRuntime,
  UpdateInfo,
} from "./types";

export interface DiscoverParams {
  ociConfigPath: string;
  profile: string;
  region: string;
  compartmentId: string;
  operatingSystem: string;
}

export const api = {
  getAppInfo: () => invoke<AppInfo>("get_app_info"),
  getConfig: () => invoke<TaskConfig>("get_config"),
  saveConfig: (config: TaskConfig) => invoke<TaskConfig>("save_config", { config }),
  checkConnection: (config?: TaskConfig) =>
    invoke<ConnectionInfo>("check_connection", { config: config ?? null }),
  runDiscover: (params: DiscoverParams) =>
    invoke<DiscoverResult>("run_discover", { params }),
  listOciProfiles: (path: string) =>
    invoke<OciProfileSummary[]>("list_oci_profiles", { path }),
  generateOciApiKey: (configPath: string, profile: string) =>
    invoke<GeneratedOciKey>("generate_oci_api_key", { configPath, profile }),
  initOciProfile: (params: InitOciParams) =>
    invoke<InitOciResult>("init_oci_profile", { params }),
  generateSshKey: (path: string, overwrite = false) =>
    invoke<GeneratedSshKey>("generate_ssh_key", { path, overwrite }),
  startTask: (config?: TaskConfig) =>
    invoke<TaskRuntime>("start_task", { config: config ?? null }),
  stopTask: () => invoke<TaskRuntime>("stop_task"),
  retryNow: () => invoke<void>("retry_now"),
  getTaskState: () => invoke<TaskRuntime>("get_task_state"),
  listInstances: (config?: TaskConfig) =>
    invoke<InstanceInfo[]>("list_instances", { config: config ?? null }),
  getInstanceDetails: (instanceId: string) => invoke<InstanceDetails>("get_instance_details", { instanceId }),
  exportInstanceSshKey: (instanceId: string, kind: "public" | "private", destination: string) =>
    invoke<string>("export_instance_ssh_key", { instanceId, kind, destination }),
  cachedInstances: () => invoke<InstanceInfo[]>("cached_instances"),
  instanceAction: (instanceId: string, action: string) =>
    invoke<void>("instance_action", { instanceId, action }),
  getFreeQuota: () => invoke<FreeQuota>("get_free_quota"),
  getIdleRisk: (instanceId: string) =>
    invoke<IdleRisk>("get_idle_risk", { instanceId }),
  readLogs: (filter: LogFilter) => invoke<PagedLogs>("read_logs", { filter }),
  recentLogs: (limit = 20) => invoke<LogEntry[]>("recent_logs", { limit }),
  exportLogs: (filter: LogFilter, format: "txt" | "json") =>
    invoke<string>("export_logs", { filter, format, dir: null }),
  clearLogs: () => invoke<void>("clear_logs"),
  listProfiles: () => invoke<ProfileConfig[]>("list_profiles"),
  saveProfile: (profile: ProfileConfig) =>
    invoke<ProfileConfig[]>("save_profile", { profile }),
  deleteProfile: (name: string) =>
    invoke<ProfileConfig[]>("delete_profile", { name }),
  switchProfile: (name: string) =>
    invoke<TaskConfig>("switch_profile", { name }),
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) =>
    invoke<Settings>("save_settings", { settings }),
  sendTestNotification: () => invoke<void>("send_test_notification"),
  checkUpdate: () => invoke<UpdateInfo>("check_update"),
  resetAll: () => invoke<TaskConfig>("reset_all"),
};
