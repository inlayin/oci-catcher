import { api } from "./api";
import type {
  AppInfo,
  ConnectionInfo,
  FreeQuota,
  InstanceInfo,
  LogEntry,
  ProfileConfig,
  Settings,
  TaskConfig,
  TaskRuntime,
} from "./types";

export const EVT = {
  runtime: "app:runtime",
  log: "app:log",
  config: "app:config",
  settings: "app:settings",
  profiles: "app:profiles",
  connection: "app:connection",
  instances: "app:instances",
} as const;

export interface ConnectionState {
  status: "unknown" | "checking" | "ok" | "error";
  info: ConnectionInfo | null;
  error: string | null;
  checkedAt: string | null;
}

export const state = {
  appInfo: null as AppInfo | null,
  config: null as TaskConfig | null,
  runtime: null as TaskRuntime | null,
  settings: null as Settings | null,
  profiles: [] as ProfileConfig[],
  connection: { status: "unknown", info: null, error: null, checkedAt: null } as ConnectionState,
  instances: [] as InstanceInfo[],
  quota: null as FreeQuota | null,
  recent: [] as LogEntry[],
  page: "overview",
};

function emit<T>(name: string, detail?: T) {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export function on<T>(name: string, fn: (detail: T) => void): () => void {
  const handler = (event: Event) => fn((event as CustomEvent<T>).detail);
  window.addEventListener(name, handler);
  return () => window.removeEventListener(name, handler);
}

export async function hydrate() {
  const [appInfo, config, runtime, settings, profiles, recent, cached] = await Promise.all([
    api.getAppInfo(),
    api.getConfig(),
    api.getTaskState(),
    api.getSettings(),
    api.listProfiles(),
    api.recentLogs(60).catch(() => [] as LogEntry[]),
    api.cachedInstances().catch(() => [] as InstanceInfo[]),
  ]);
  state.appInfo = appInfo;
  state.config = config;
  state.runtime = runtime;
  state.settings = settings;
  state.profiles = profiles;
  state.recent = recent;
  state.instances = cached;
}

export async function refreshConfig(): Promise<TaskConfig> {
  const config = await api.getConfig();
  state.config = config;
  emit(EVT.config, config);
  return config;
}

export async function saveConfig(config: TaskConfig): Promise<TaskConfig> {
  const saved = await api.saveConfig(config);
  state.config = saved;
  emit(EVT.config, saved);
  return saved;
}

export async function refreshProfiles(): Promise<ProfileConfig[]> {
  state.profiles = await api.listProfiles();
  emit(EVT.profiles, state.profiles);
  return state.profiles;
}

export async function refreshSettings(): Promise<Settings> {
  state.settings = await api.getSettings();
  emit(EVT.settings, state.settings);
  return state.settings;
}

let connectionVersion = 0;

export async function checkConnection(quiet = false): Promise<ConnectionState> {
  const version = ++connectionVersion;
  const config = state.config;
  const configKey = JSON.stringify(config);
  state.connection = { ...state.connection, status: "checking" };
  emit(EVT.connection, state.connection);
  try {
    const info = await api.checkConnection(config ?? undefined);
    if (version !== connectionVersion || configKey !== JSON.stringify(state.config)) return state.connection;
    state.connection = {
      status: "ok",
      info,
      error: null,
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    if (version !== connectionVersion || configKey !== JSON.stringify(state.config)) return state.connection;
    state.connection = {
      status: "error",
      info: null,
      error: String(error),
      checkedAt: new Date().toISOString(),
    };
    if (!quiet) {
      // surfaced by callers via toast
    }
  }
  emit(EVT.connection, state.connection);
  return state.connection;
}

export function setRuntime(runtime: TaskRuntime) {
  state.runtime = runtime;
  emit(EVT.runtime, runtime);
}

export function pushLog(entry: LogEntry) {
  state.recent = [entry, ...state.recent].slice(0, 500);
  emit(EVT.log, entry);
}

export function setInstances(instances: InstanceInfo[]) {
  state.instances = instances;
  emit(EVT.instances, instances);
}

export function setQuota(quota: FreeQuota | null) {
  state.quota = quota;
}
