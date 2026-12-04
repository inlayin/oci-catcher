export type TaskStatus =
  | "idle"
  | "validating"
  | "running"
  | "waiting"
  | "stopping"
  | "success"
  | "stopped"
  | "error";

export interface TaskConfig {
  profile: string;
  ociConfigPath: string;
  region: string;
  compartmentId: string;
  availabilityDomains: string[];
  disabledAvailabilityDomains: string[];
  subnetId: string;
  imageId: string;
  sshKeyFile: string;
  shape: string;
  ocpus: number;
  memoryGb: number;
  bootVolumeGb: number;
  displayName: string;
  retryIntervalSec: number;
  maxAttempts: number | null;
  rotateAvailabilityDomains: boolean;
}

export interface TaskError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface AdRuntime {
  name: string;
  status: "unknown" | "trying" | "capacity" | "available" | "error" | string;
  attempts: number;
  lastProbeAt: string | null;
}

export interface TaskRuntime {
  status: TaskStatus;
  attempts: number;
  startedAt: string | null;
  nextAttemptAt: string | null;
  currentAd: string | null;
  rotationIndex: number;
  retryToken: string | null;
  lastError: TaskError | null;
  instanceId: string | null;
  intervalSec: number;
  adStats: AdRuntime[];
  updatedAt: string | null;
  message: string | null;
}

export interface InstanceInfo {
  id: string;
  displayName: string;
  state: string;
  shape: string;
  ocpus: number;
  memoryGb: number;
  availabilityDomain: string;
  publicIp: string | null;
  bootVolumeGb: number;
  createdAt: string;
  imageId?: string | null;
  subnetId?: string | null;
  compartmentId: string;
}

export type LogLevel = "info" | "warn" | "error" | "ok";
export type LogSource = "task" | "oci" | "notify" | "config" | "instance";

export interface LogEntry {
  ts: string;
  level: LogLevel;
  source: LogSource;
  message: string;
  durationMs?: number | null;
  requestId?: string | null;
}

export interface LogFilter {
  search: string;
  level: string;
  source: string;
  sinceHours: number | null;
  page: number;
  pageSize: number;
}

export interface PagedLogs {
  items: LogEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface NotificationSettings {
  desktop: boolean;
  sound: boolean;
  onSuccess: boolean;
  onFailure: boolean;
}

export interface RuntimeSettings {
  autostart: boolean;
  tray: boolean;
  checkUpdates: boolean;
  language: string;
  theme: string;
}

export interface Settings {
  notifications: NotificationSettings;
  runtime: RuntimeSettings;
  failureThreshold: number;
}

export interface ProfileConfig {
  name: string;
  region: string;
  accountType: string;
  configPath: string;
  keyFile: string;
  task?: TaskConfig | null;
}

export interface FreeQuota {
  amdInstancesUsed: number;
  amdInstancesLimit: number;
  ocpusUsed: number;
  ocpusLimit: number;
  memoryUsed: number;
  memoryLimit: number;
  storageUsed: number;
  bootStorageUsed: number;
  blockStorageUsed: number;
  storageLimit: number;
  instanceCount: number;
  runningCount: number;
  warning?: string | null;
}

export interface IdleRisk {
  cpu: number | null;
  memory: number | null;
  network: number | null;
  verdict: "safe" | "near" | "risk" | "unknown" | string;
  note: string;
  checkedAt: string;
}

export interface DiscoverSubnet {
  id: string;
  displayName: string;
  cidrBlock?: string | null;
}

export interface DiscoverImage {
  id: string;
  displayName: string;
  operatingSystem: string;
}

export interface DiscoverResult {
  region: string;
  tenancy: string;
  tenancyName?: string | null;
  homeRegion?: string | null;
  availabilityDomains: string[];
  subnets: DiscoverSubnet[];
  images: DiscoverImage[];
  envSnippet: string;
  warnings: string[];
}

export interface ConnectionInfo {
  ok: boolean;
  user: string;
  tenancy: string;
  tenancyName?: string | null;
  region: string;
  homeRegion?: string | null;
}

export interface OciProfileSummary {
  name: string;
  region: string;
  user: string;
  tenancy: string;
  keyFile: string;
  fingerprint: string;
  hasPassphrase: boolean;
}

export interface GeneratedOciKey {
  publicKey: string;
  publicKeyPath: string;
  privateKeyPath: string;
  fingerprint: string;
  configPath: string;
}

export interface InitOciParams {
  configPath: string;
  profile: string;
  region: string;
  user: string;
  tenancy: string;
  fingerprint: string;
  privateKeyPath: string;
  sshKeyFile: string;
}

export interface InitOciResult {
  profile: OciProfileSummary;
  configPath: string;
  privateKeyPath: string;
  backupPath?: string | null;
  config: TaskConfig;
}

export interface GeneratedSshKey {
  publicKey: string;
  privateKeyPath: string;
  publicKeyPath: string;
  existing: boolean;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion?: string | null;
  updateAvailable: boolean;
  url?: string | null;
  notes?: string | null;
  checkedAt: string;
}

export interface AppInfo {
  version: string;
  buildDate: string;
  configDir: string;
  dataDir: string;
  os: string;
}

export const SOURCE_LABELS: Record<string, string> = {
  task: "抢机任务",
  oci: "OCI API",
  notify: "通知",
  config: "配置",
  instance: "实例",
};

export interface InstanceNetwork {
  id: string; name: string; primary: boolean;
  publicIp: string | null; privateIp: string | null;
  hostname: string | null; macAddress: string | null;
  subnetId: string | null; subnetName: string | null;
  subnetCidr: string | null; vcnId: string | null;
}

export interface InstanceDetails {
  instance: InstanceInfo;
  region: string; faultDomain: string | null; launchMode: string | null;
  imageName: string | null; operatingSystem: string | null; defaultUsername: string | null;
  networks: InstanceNetwork[];
  bootVolumes: {id: string; displayName: string; sizeInGBs: number; lifecycleState: string; vpusPerGB: number | null}[];
  ssh: {
    publicKeyAvailable: boolean; privateKeyAvailable: boolean; fingerprints: string[];
    localPublicKeyPath: string | null; localPrivateKeyPath: string | null; note: string;
  };
  warnings: string[];
}
