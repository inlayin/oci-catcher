import { api } from "./api";
import { state } from "./store";
import { toast } from "./ui";
import type { UpdateInfo } from "./types";

export const RELEASES_URL = "https://github.com/inlayin/oci-catcher/releases";
export const UPDATE_EVENT = "app:update-result";
const DAY = 24 * 60 * 60 * 1000;
let pending: Promise<UpdateInfo> | null = null;
let lastAttempt = 0;
export let latestUpdate: UpdateInfo | null = null;
export let updateError = "";

function read(key: string): string | null {
  try { return localStorage.getItem(`oci-catcher:update:${key}`); } catch { return null; }
}
function write(key: string, value: string) {
  try { localStorage.setItem(`oci-catcher:update:${key}`, value); } catch { /* keep session checks working */ }
}
function attemptKey() { return `attempt:${state.appInfo?.version || "unknown"}`; }

export function checkForUpdates(): Promise<UpdateInfo> {
  if (pending) return pending;
  lastAttempt = Date.now();
  write(attemptKey(), String(lastAttempt));
  updateError = "";
  pending = api.checkUpdate().then(info => {
    latestUpdate = info;
    write("result", JSON.stringify(info));
    return info;
  }).catch(error => {
    updateError = String(error);
    throw error;
  }).finally(() => {
    pending = null;
    window.dispatchEvent(new Event(UPDATE_EVENT));
  });
  window.dispatchEvent(new Event(UPDATE_EVENT));
  return pending;
}

export function updateBusy() { return pending !== null; }

export async function maybeCheckForUpdates(): Promise<void> {
  if (!state.settings?.runtime.checkUpdates || pending) return;
  const previous = Math.max(lastAttempt, Number(read(attemptKey())) || 0);
  // A future timestamp (for example after a clock correction) must not block forever.
  if (previous <= Date.now() && Date.now() - previous < DAY) return;
  try {
    const info = await checkForUpdates();
    if (!state.settings?.runtime.checkUpdates) return;
    if (info.updateAvailable && info.latestVersion && read("notified") !== info.latestVersion) {
      toast(`发现新版本 v${info.latestVersion}，请到「设置 → 关于」查看并下载`, "success", 10000);
      write("notified", info.latestVersion);
    }
  } catch { /* background failures stay available in Settings without interrupting work */ }
}

export function startUpdateChecks() {
  try {
    const saved: UpdateInfo = JSON.parse(read("result") || "null");
    if (saved?.currentVersion === state.appInfo?.version) latestUpdate = saved;
  } catch { /* ignore a damaged cache */ }
  void maybeCheckForUpdates();
  window.setInterval(() => { void maybeCheckForUpdates(); }, 60 * 60 * 1000);
  window.addEventListener("online", () => { void maybeCheckForUpdates(); });
}
